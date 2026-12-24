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
  /** the runner killed the child (abort or `stop()`) */
  killed: boolean
  /** the signal that ended the child, whoever sent it (with `killed: false`: not the runner, e.g. the OOM killer) */
  signal: Subprocess['signalCode']
  /** last 20 lines */
  stderrTail: string[]
}

const NEWLINE = /\r\n|\r|\n/ // fluent's `nlRegexp`: ffmpeg ends progress lines with \r
const STDERR_TAIL = 20
/** Long enough for a large file on a slow network mount. */
const FFPROBE_TIMEOUT_MS = 10 * 60_000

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
export const extractError = (lines: string[]) => lines.reduce<string[]>((messages, line) => (line.startsWith(' ') || line.startsWith('[') ? [] : [...messages, line]), []).join('\n')

/** The `Error` fluent passes to its 'error' event for a failed run, as legacy's `${err}` prints it. */
export const fluentError = (result: FfmpegResult) => `Error: ${fluentErrorText(result, result.stderrTail)}`

/** The message of that `Error`. */
export const fluentErrorText = (result: FfmpegResult, stderrLines: string[]) =>
  result.signal ? `ffmpeg was killed with signal ${result.signal}` : `ffmpeg exited with code ${result.code}: ${extractError(stderrLines)}`

async function readLines(stream: ReadableStream<Uint8Array>, onLine: (line: string) => void): Promise<void> {
  const decoder = new TextDecoder()
  let current = ''
  for await (const chunk of stream) {
    const lines = (current + decoder.decode(chunk, { stream: true })).split(NEWLINE)
    current = lines.pop()!
    for (const line of lines) onLine(line)
  }
  current += decoder.decode() // the bytes held back for a split character
  if (current) onLine(current)
}

// Legacy `BinaryManager.defaultRequiredBinaries` executables (`managers/BinaryManager.js:324-325`), in legacy's order.
const BINARIES = [
  { name: 'ffmpeg', envVariable: 'FFMPEG_PATH', key: 'ffmpegPath' },
  { name: 'ffprobe', envVariable: 'FFPROBE_PATH', key: 'ffprobePath' }
] as const
type BinaryName = (typeof BINARIES)[number]['name']

/**
 * Legacy `Binary.find` steps 1-2 (`managers/BinaryManager.js:239-246`): the env path if the file exists, else the first one on PATH.
 * No version check, and steps 3-4 (legacy's own download folders) are not ported (`porting/media.md`).
 */
async function findBinary(name: BinaryName, configured: string | undefined): Promise<string | null> {
  if (configured && (await Bun.file(configured).exists())) return configured
  const onPath = Bun.which(name)
  return onPath && (await Bun.file(onPath).exists()) ? onPath : null
}

/**
 * The only way to run ffmpeg and ffprobe (PORTING Conventions): `Bun.spawn` with an argument array, never a shell.
 * Children are tracked so `stop()` can kill them on shutdown.
 */
export class FfmpegRunner {
  /** Running children, each with its kill function. */
  private readonly children = new Map<Subprocess, () => void>()
  /** Paths `start()` resolved, like legacy rewriting `process.env.FFMPEG_PATH` / `FFPROBE_PATH`. */
  private readonly resolved: Partial<Record<BinaryName, string>> = {}

  constructor(private readonly ctx: Pick<PortContext, 'config'>) {}

  /** The path `start()` found; before `start()` (or when none was found) `FFMPEG_PATH`, else `Bun.which('ffmpeg')`, else the bare name. */
  get ffmpegPath(): string {
    return this.resolved.ffmpeg ?? this.ctx.config.ffmpegPath ?? Bun.which('ffmpeg') ?? 'ffmpeg'
  }

  /** The path `start()` found; before `start()` (or when none was found) `FFPROBE_PATH`, else `Bun.which('ffprobe')`, else the bare name. */
  get ffprobePath(): string {
    return this.resolved.ffprobe ?? this.ctx.config.ffprobePath ?? Bun.which('ffprobe') ?? 'ffprobe'
  }

  /**
   * Legacy `BinaryManager.init` (`managers/BinaryManager.js:337-364`), path lookup only (no download, `porting/media.md`).
   * `SKIP_BINARIES_CHECK=1`: no lookup, and an unset `FFMPEG_PATH` / `FFPROBE_PATH` fails the start-up (legacy: fatal, exit 1).
   * Otherwise each binary is looked up and logged as `findRequiredBinaries` does (`:400-415`); a missing one is logged and start still resolves.
   */
  async start(): Promise<void> {
    const { config } = this.ctx
    if (config.skipBinariesCheck) {
      for (const { envVariable, key } of BINARIES) {
        if (!config[key]) {
          const message = `[BinaryManager] Environment variable ${envVariable} must be set`
          logger.fatal(message)
          throw new Error(message)
        }
      }
      logger.info('[BinaryManager] Skipping check for binaries')
      return
    }
    const missing: string[] = []
    for (const { name, envVariable, key } of BINARIES) {
      const path = await findBinary(name, config[key])
      if (path) {
        logger.info(`[BinaryManager] Found valid executable ${name} at ${path}`)
        if (config[key] !== path) logger.info(`[BinaryManager] Updating process.env.${envVariable}`)
        this.resolved[name] = path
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
      // A kill that lands after ffmpeg finished (stderr closed, not yet deregistered) does not make a finished run `killed`.
      return { code: proc.exitCode, killed: killed && proc.signalCode === 'SIGKILL', signal: proc.signalCode, stderrTail }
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
   * Legacy `libs/nodeFfprobe`: its arguments and `-export_all` (mp4 atoms ffmpeg has no name for; other formats ignore it), the parsed JSON (with `-show_error`, a file ffprobe cannot read answers
   * `{ error: { code, string } }`), or rejects when ffprobe cannot run or with the `JSON.parse` error (legacy never reads stderr).
   * Also rejects when a signal ended ffprobe, and after `timeoutMs`, when it is killed (`porting/media.md`).
   * The file is passed after `-i` (legacy: bare last argument; same output) so a name starting with `-` is never an option (`porting/media.md`).
   */
  async ffprobeJson(file: string, timeoutMs = FFPROBE_TIMEOUT_MS): Promise<Record<string, unknown>> {
    const args = ['-hide_banner', '-loglevel', 'fatal', '-show_error', '-show_format', '-show_streams', '-show_programs', '-show_chapters', '-show_private_data', '-export_all', '1', '-print_format', 'json', '-i', file]
    const proc = Bun.spawn([this.ffprobePath, ...args], { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' })
    let stopped = false
    const kill = () => {
      stopped = true
      proc.kill('SIGKILL')
    }
    this.children.set(proc, kill)
    let timer: Timer | undefined
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        kill()
        // Not after its exit: a process that waits for a dead mount does not end, not even when killed.
        reject(new Error(`ffprobe did not finish within ${timeoutMs / 1000} seconds and was stopped`))
      }, timeoutMs)
    })
    try {
      const [stdout] = await Promise.race([Promise.all([new Response(proc.stdout).text(), proc.exited]), timeout])
      if (proc.signalCode) throw new Error(stopped ? 'ffprobe was stopped' : `ffprobe was killed with signal ${proc.signalCode}${proc.signalCode === 'SIGKILL' ? ', probably because the server ran out of memory' : ''}`)
      return JSON.parse(stdout)
    } finally {
      clearTimeout(timer)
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
