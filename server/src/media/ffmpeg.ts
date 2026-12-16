import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Subprocess } from 'bun'
import { logger } from '../lib/logger'
import type { PortContext } from '../ports/context'

/** fluent-ffmpeg's `progress` fields that legacy reads (`timemark`, `targetSize`), plus seconds parsed from `timemark` (P3-R8). */
export interface FfmpegProgress {
  timemark: string
  seconds: number
  /** fluent's parseInt of stderr `size=` in kB; NaN for `N/A` */
  targetSize: number
}

export interface FfmpegRunOptions {
  /** abort → SIGKILL the child, result `killed: true` */
  signal?: AbortSignal
  /** fluent's 'stderr' event, one line at a time */
  onStderrLine?: (line: string) => void
  /** from stderr `time=` lines, like fluent */
  onProgress?: (p: FfmpegProgress) => void
  /** fluent's 'start' (legacy logs it) */
  onStart?: (commandLine: string) => void
  /** piped input (podcast download), else 'ignore' */
  stdin?: ReadableStream<Uint8Array>
}

export interface FfmpegResult {
  code: number | null
  killed: boolean
  /** last 20 lines */
  stderrTail: string[]
}

const NEWLINE = /\r\n|\r|\n/ // fluent's `nlRegexp`: ffmpeg ends progress lines with \r
const STDERR_TAIL = 20

/** fluent's `utils.timemarkToSeconds` (`libs/fluentFfmpeg/utils.js:236-260`). */
function timemarkToSeconds(timemark: string): number {
  if (!timemark.includes(':') && timemark.includes('.')) return Number(timemark)
  const parts = timemark.split(':')
  let secs = Number(parts.pop())
  if (parts.length) secs += Number(parts.pop()) * 60
  if (parts.length) secs += Number(parts.pop()) * 3600
  return secs
}

/** fluent's `parseProgressLine` + `extractProgress` (`libs/fluentFfmpeg/utils.js:19-41, 325-346`), the fields legacy reads. Null for a line that is not progress. */
export function parseProgress(line: string): FfmpegProgress | null {
  const progress: Record<string, string> = {}
  for (const part of line.replace(/=\s+/g, '=').trim().split(' ')) {
    const [key, value] = part.split('=', 2)
    if (value === undefined) return null
    progress[key!] = value
  }
  // fluent would emit `timemark: undefined` here; every ffmpeg progress line has `time=`, so such a line is not reported.
  if (progress.time === undefined) return null
  return { timemark: progress.time, seconds: timemarkToSeconds(progress.time), targetSize: parseInt(progress.size || progress.Lsize || '', 10) }
}

/** fluent's `utils.extractError`: the last stderr lines that don't start with a space or `[`. */
const extractError = (lines: string[]) => lines.reduce<string[]>((messages, line) => (line.startsWith(' ') || line.startsWith('[') ? [] : [...messages, line]), []).join('\n')

/** The `Error` fluent passes to its 'error' event for a failed run, as legacy's `${err}` prints it. */
const fluentError = (result: FfmpegResult) =>
  result.killed ? 'Error: ffmpeg was killed with signal SIGKILL' : `Error: ffmpeg exited with code ${result.code}: ${extractError(result.stderrTail)}`

async function readLines(stream: ReadableStream<Uint8Array>, onLine: (line: string) => void): Promise<void> {
  const decoder = new TextDecoder()
  let current = ''
  for await (const chunk of stream) {
    const lines = (current + decoder.decode(chunk, { stream: true })).split(NEWLINE)
    current = lines.pop()!
    for (const line of lines) onLine(line)
  }
  if (current) onLine(current)
}

/**
 * The only way to run ffmpeg and ffprobe (PORTING Conventions): `Bun.spawn` with an argument array, never a shell.
 * Children are tracked so `stop()` can kill them on shutdown.
 */
export class FfmpegRunner {
  /** Running children, each with its kill function. */
  private readonly children = new Map<Subprocess, () => void>()

  constructor(private readonly ctx: Pick<PortContext, 'config'>) {}

  /** Resolved path: `FFMPEG_PATH`, else `Bun.which('ffmpeg')`, else the bare name. */
  get ffmpegPath(): string {
    return this.ctx.config.ffmpegPath ?? Bun.which('ffmpeg') ?? 'ffmpeg'
  }

  /** Resolved path: `FFPROBE_PATH`, else `Bun.which('ffprobe')`, else the bare name. */
  get ffprobePath(): string {
    return this.ctx.config.ffprobePath ?? Bun.which('ffprobe') ?? 'ffprobe'
  }

  /**
   * Legacy `BinaryManager.findRequiredBinaries` log lines (`managers/BinaryManager.js:400-415`), path lookup only: no version
   * check and no download (the Docker image ships ffmpeg); a missing binary is logged and start still resolves.
   */
  async start(): Promise<void> {
    const missing: string[] = []
    for (const [name, path] of [['ffmpeg', this.ffmpegPath], ['ffprobe', this.ffprobePath]] as const) {
      // The bare name means PATH had none: a file of that name in the working directory is not what spawn would run.
      if (path !== name && (await Bun.file(path).exists())) {
        logger.info(`[BinaryManager] Found valid executable ${name} at ${path}`)
      } else {
        logger.info(`[BinaryManager] ${name} not found or not a valid version`)
        missing.push(name)
      }
    }
    if (missing.length) logger.error(`[BinaryManager] Failed to find or install required binaries: ${missing.join(', ')}`)
  }

  /** Kills every running child (SIGKILL), waits for their exit. */
  async stop(): Promise<void> {
    const children = [...this.children]
    for (const [, kill] of children) kill()
    await Promise.all(children.map(([child]) => child.exited))
  }

  async ffmpeg(args: string[], opts: FfmpegRunOptions = {}): Promise<FfmpegResult> {
    const proc = Bun.spawn([this.ffmpegPath, ...args], { stdin: opts.stdin ?? 'ignore', stdout: 'ignore', stderr: 'pipe' })
    let killed = false // Bun's `proc.killed` is also true after a normal exit
    const kill = () => {
      killed = true
      proc.kill('SIGKILL')
    }
    this.children.set(proc, kill)
    opts.signal?.addEventListener('abort', kill, { once: true })
    if (opts.signal?.aborted) kill()
    const stderrTail: string[] = []
    try {
      opts.onStart?.(`ffmpeg ${args.join(' ')}`)
      await readLines(proc.stderr, (line) => {
        stderrTail.push(line)
        if (stderrTail.length > STDERR_TAIL) stderrTail.shift()
        opts.onStderrLine?.(line)
        const progress = opts.onProgress && parseProgress(line)
        if (progress) opts.onProgress!(progress)
      })
      await proc.exited
      return { code: proc.exitCode, killed, stderrTail }
    } catch (error) {
      kill() // a throwing callback must not leave the child running
      await proc.exited
      throw error
    } finally {
      opts.signal?.removeEventListener('abort', kill)
      this.children.delete(proc)
    }
  }

  /**
   * Legacy `libs/nodeFfprobe`: its arguments, the parsed JSON (with `-show_error`, a file ffprobe cannot read answers
   * `{ error: { code, string } }`), or rejects when ffprobe cannot run or its output is not JSON (with the stderr text when there is one).
   * The file is passed after `-i` (legacy: bare last argument; same output) so a name starting with `-` is never an option.
   */
  async ffprobeJson(file: string): Promise<Record<string, unknown>> {
    const args = ['-hide_banner', '-loglevel', 'fatal', '-show_error', '-show_format', '-show_streams', '-show_programs', '-show_chapters', '-show_private_data', '-print_format', 'json', '-i', file]
    const proc = Bun.spawn([this.ffprobePath, ...args], { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' })
    this.children.set(proc, () => proc.kill('SIGKILL'))
    try {
      const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
      try {
        return JSON.parse(stdout)
      } catch (error) {
        throw stderr.trim() ? new Error(stderr.trim()) : error
      }
    } finally {
      this.children.delete(proc)
    }
  }

  /** Legacy `ffmpegHelpers.extractCoverArt(filepath, outputpath)` (`utils/ffmpegHelpers.js:51-75`): resolves the output path or `false`. */
  async extractCoverArt(file: string, outputPath: string): Promise<string | false> {
    await mkdir(dirname(outputPath), { recursive: true })
    try {
      const result = await this.ffmpeg(['-i', file, '-y', '-map', '0:v:0', '-frames:v', '1', outputPath], {
        onStart: (cmd) => logger.debug(`[FfmpegHelpers] Extract Cover Cmd: ${cmd}`)
      })
      if (result.code === 0) {
        logger.debug(`[FfmpegHelpers] Cover Art Extracted Successfully`)
        return outputPath
      }
      logger.error(`[FfmpegHelpers] Extract Cover Error ${fluentError(result)}`)
    } catch (error) {
      logger.error(`[FfmpegHelpers] Extract Cover Error ${error}`)
    }
    return false
  }
}
