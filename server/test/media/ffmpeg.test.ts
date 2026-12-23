import { afterEach, expect, setDefaultTimeout, spyOn, test } from 'bun:test'
import { chmod, copyFile, mkdtemp, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../../src/config'
import { logger } from '../../src/lib/logger'
import { FfmpegRunner, fluentError, parseProgress, type FfmpegProgress } from '../../src/media/ffmpeg'

setDefaultTimeout(30_000) // the first run of a cold ffmpeg or ffprobe binary can take longer than Bun's 5 s

// Real ffmpeg, from FFMPEG_PATH / FFPROBE_PATH or PATH, as CI has it.
const FIXTURES = join(import.meta.dir, '../fixtures/media')
const TINY_MP3 = join(FIXTURES, 'tiny.mp3')
const TINY_M4B = join(FIXTURES, 'tiny-chapters.m4b')
const runnerWith = (env: Record<string, string | undefined> = {}) =>
  new FfmpegRunner({ config: loadConfig({ FFMPEG_PATH: process.env.FFMPEG_PATH, FFPROBE_PATH: process.env.FFPROBE_PATH, ...env }) })
const runner = runnerWith()
const tempDir = () => mkdtemp(join(tmpdir(), 'abs-ffmpeg-'))
// A 60 s input read at native rate (`-re`): runs until killed. A per-run frequency makes its command line findable in `ps`,
// even while the same test file runs in another worktree.
const FREQ = 1000 + Math.floor(Math.random() * 8000) * 10
const longRun = (n: number) => ['-re', '-f', 'lavfi', '-i', `sine=f=${FREQ + n}:d=60`, '-f', 'null', '-']
const runningWith = async (marker: string) => (await new Response(Bun.spawn(['ps', '-A', '-o', 'args=']).stdout).text()).split('\n').filter((l) => l.includes(marker))

afterEach(() => runner.stop())

test('ffmpeg resolves code 0 and calls onStart with the command line', async () => {
  const starts: string[] = []
  const result = await runner.ffmpeg(['-i', TINY_MP3, '-f', 'null', '-'], { onStart: (cmd) => starts.push(cmd) })
  expect(result).toMatchObject({ code: 0, killed: false, signal: null })
  // fluent-ffmpeg's 'start' event: `'ffmpeg ' + args.join(' ')`
  expect(starts).toEqual([`ffmpeg -i ${TINY_MP3} -f null -`])
})

test('stdin pipes a stream into ffmpeg', async () => {
  const result = await runner.ffmpeg(['-i', 'pipe:0', '-f', 'null', '-'], { stdin: Bun.file(TINY_MP3).stream() })
  expect(result.code).toBe(0)
})

test('onProgress reports timemark and seconds from stderr time= lines', async () => {
  const progress: FfmpegProgress[] = []
  const result = await runner.ffmpeg(['-i', TINY_M4B, '-f', 'null', '-'], { onProgress: (p) => progress.push(p) })
  expect(result.code).toBe(0)
  const last = progress.at(-1)!
  expect(last.timemark).toMatch(/^\d\d:\d\d:\d\d\.\d\d$/)
  expect(last.seconds).toBeGreaterThanOrEqual(1.9)
})

test('onProgress reports targetSize in kB', () => {
  expect(parseProgress('size=     256kB time=00:00:01.00 bitrate=2097.2kbits/s speed=1.01x')).toEqual({ timemark: '00:00:01.00', seconds: 1, targetSize: 256 })
  const na = parseProgress('size=N/A time=01:02:03.50 bitrate=N/A speed= 437x')!
  expect(na.targetSize).toBeNaN()
  expect(na.seconds).toBe(3723.5)
  expect(parseProgress('frame=    1 fps=0.0 q=-0.0 Lsize=       1kB time=00:00:00.04 bitrate= 167.8kbits/s speed=0.5x')!.targetSize).toBe(1)
  expect(parseProgress('Stream mapping:')).toBeNull()
  expect(parseProgress('  Stream #0:0 -> #0:0 (mp3 (mp3float) -> pcm_s16le (native))')).toBeNull()
})

test('onStderrLine gets every stderr line; stderrTail keeps the last 20', async () => {
  const lines: string[] = []
  const result = await runner.ffmpeg(['-loglevel', 'debug', '-i', TINY_MP3, '-f', 'null', '-'], { onStderrLine: (l) => lines.push(l) })
  expect(result.code).toBe(0)
  expect(lines.length).toBeGreaterThan(20)
  expect(lines.some((l) => l.includes('tiny.mp3'))).toBe(true)
  expect(result.stderrTail).toEqual(lines.slice(-20))
})

test('a non-zero exit resolves with that code', async () => {
  const result = await runner.ffmpeg(['-i', join(await tempDir(), 'missing.mp3'), '-f', 'null', '-'])
  expect(result.code).not.toBe(0)
  expect(result.code).not.toBeNull()
  expect(result.killed).toBe(false)
  expect(result.stderrTail.join('\n')).toContain('No such file or directory')
})

test('abort kills the child: result killed true, no process left', async () => {
  const controller = new AbortController()
  setTimeout(() => controller.abort(), 200)
  const started = Date.now()
  const result = await runner.ffmpeg(longRun(1), { signal: controller.signal })
  expect(result).toMatchObject({ code: null, killed: true, signal: 'SIGKILL' })
  expect(Date.now() - started).toBeLessThan(10_000)
  expect(await runningWith(`sine=f=${FREQ + 1}:d=60`)).toEqual([])
})

test('an already aborted signal kills the child at once', async () => {
  const result = await runner.ffmpeg(longRun(2), { signal: AbortSignal.abort() })
  expect(result).toMatchObject({ code: null, killed: true, signal: 'SIGKILL' })
})

test('stop kills every running child', async () => {
  const runs = [runner.ffmpeg(longRun(3)), runner.ffmpeg(longRun(4))]
  await Bun.sleep(200)
  const ours = async () => [...(await runningWith(`sine=f=${FREQ + 3}:`)), ...(await runningWith(`sine=f=${FREQ + 4}:`))]
  expect(await ours()).toHaveLength(2)
  await runner.stop()
  expect(await ours()).toEqual([])
  for (const result of await Promise.all(runs)) expect(result).toMatchObject({ code: null, killed: true, signal: 'SIGKILL' })
})

// fluent's `handleExit` names whatever signal ended ffmpeg; `killed` stays for the runner's own kills.
for (const signal of ['SIGKILL', 'SIGTERM'] as const) {
  test(`a ${signal} the runner did not send (the OOM killer): killed false, the signal in the result and the error text`, async () => {
    const fake = join(await tempDir(), 'ffmpeg')
    await writeFile(fake, `#!/bin/sh\nkill -${signal.slice(3)} $$\n`)
    await chmod(fake, 0o755)
    const result = await runnerWith({ FFMPEG_PATH: fake }).ffmpeg([])
    expect(result).toEqual({ code: null, killed: false, signal, stderrTail: [] })
    expect(fluentError(result)).toBe(`Error: ffmpeg was killed with signal ${signal}`)
  })
}

test('a file named -evil.mp3 is read as an input, never an option', async () => {
  const dir = await tempDir()
  await copyFile(TINY_MP3, join(dir, '-evil.mp3'))
  const errors = spyOn(logger, 'error').mockImplementation(() => {})
  const cwd = process.cwd()
  process.chdir(dir) // a relative name, so the argument itself starts with '-'
  try {
    expect((await runner.ffmpeg(['-i', '-evil.mp3', '-f', 'null', '-'])).code).toBe(0)
    const json = await runner.ffprobeJson('-evil.mp3')
    expect((json.format as Record<string, unknown>).filename).toBe('-evil.mp3')
    // Read as the input (which has no picture), not taken as an option.
    expect(await runner.extractCoverArt('-evil.mp3', join(dir, 'cover.jpg'))).toBe(false)
    expect(errors.mock.calls[0]![0]).toContain('matches no streams') // ffmpeg's text varies by version
  } finally {
    process.chdir(cwd)
    errors.mockRestore()
  }
})

test("a path with it's ü #1.mp3 works", async () => {
  const file = join(await tempDir(), "it's ü #1.mp3")
  await copyFile(TINY_MP3, file)
  expect((await runner.ffmpeg(['-i', file, '-f', 'null', '-'])).code).toBe(0)
  expect(((await runner.ffprobeJson(file)).format as Record<string, unknown>).filename).toBe(file)
})

test('ffprobeJson returns format, streams and chapters for tiny-chapters.m4b', async () => {
  const json = await runner.ffprobeJson(TINY_M4B)
  expect(json.format).toMatchObject({ filename: TINY_M4B, nb_streams: 3 })
  expect((json.streams as { codec_type: string }[]).map((s) => s.codec_type)).toEqual(['audio', 'data', 'video'])
  expect((json.chapters as { tags: { title: string } }[]).map((c) => c.tags.title)).toEqual(['Chapter 1', 'Chapter 2'])
})

// Legacy `nodeFfprobe` resolves ffprobe's `-show_error` JSON for a missing file (the prober reads `raw.error.string`);
// it rejects only when the output is not JSON or ffprobe cannot run.
test('ffprobeJson answers the error object for a missing file and rejects when ffprobe cannot run', async () => {
  const missing = join(await tempDir(), 'missing.mp3')
  expect(await runner.ffprobeJson(missing)).toEqual({ error: { code: -2, string: 'No such file or directory' } })
  await expect(runnerWith({ FFPROBE_PATH: '/nonexistent/ffprobe' }).ffprobeJson(TINY_MP3)).rejects.toThrow()
})

test('ffprobeJson rejects with the JSON.parse error when the output is not JSON (legacy ignores stderr)', async () => {
  const fake = join(await tempDir(), 'ffprobe')
  await writeFile(fake, '#!/bin/sh\necho "not json"\necho "some stderr text" >&2\n')
  await chmod(fake, 0o755)
  const rejection = runnerWith({ FFPROBE_PATH: fake }).ffprobeJson(TINY_MP3)
  await expect(rejection).rejects.toBeInstanceOf(SyntaxError)
})

// Upstream #5750: killed for lack of memory, ffprobe leaves a "{", and legacy reports a JSON syntax error.
test.each([
  ['KILL', 'ffprobe was killed with signal SIGKILL, probably because the server ran out of memory'],
  ['TERM', 'ffprobe was killed with signal SIGTERM']
])('ffprobeJson names the signal SIG%s that ended ffprobe', async (signal, message) => {
  const fake = join(await tempDir(), 'ffprobe')
  await writeFile(fake, `#!/bin/sh\nprintf '{'\nkill -${signal} $$\n`)
  await chmod(fake, 0o755)
  await expect(runnerWith({ FFPROBE_PATH: fake }).ffprobeJson(TINY_MP3)).rejects.toThrow(new Error(message))
})

// Upstream #5843: legacy waits forever, and the library stays "scanning".
test('ffprobeJson kills an ffprobe that takes too long, and does not wait for a child that holds its output', async () => {
  const dir = await tempDir()
  const fake = join(dir, 'ffprobe')
  await writeFile(fake, `#!/bin/sh\necho $$ > '${dir}/pid'\nsleep 5\n`)
  await chmod(fake, 0o755)
  const hung = runnerWith({ FFPROBE_PATH: fake })
  const started = Date.now()
  await expect(hung.ffprobeJson(TINY_MP3, 500)).rejects.toThrow(new Error('ffprobe did not finish within 0.5 seconds and was stopped'))
  await hung.stop()
  expect(Date.now() - started).toBeLessThan(4000)
  const pid = Number(await Bun.file(join(dir, 'pid')).text())
  await Bun.sleep(100)
  expect(() => process.kill(pid, 0)).toThrow() // no such process
})

test('extractCoverArt writes the attached picture and resolves the output path; resolves false for tiny.mp3 (no picture)', async () => {
  const dir = await tempDir()
  const output = join(dir, 'new-dir', 'cover.jpg') // the folder is created, like legacy's ensureDir
  expect(await runner.extractCoverArt(TINY_M4B, output)).toBe(output)
  expect((await stat(output)).size).toBeGreaterThan(0)
  const errors = spyOn(logger, 'error').mockImplementation(() => {})
  try {
    expect(await runner.extractCoverArt(TINY_MP3, join(dir, 'none.jpg'))).toBe(false)
    expect(errors.mock.calls[0]![0]).toStartWith('[FfmpegHelpers] Extract Cover Error Error: ffmpeg exited with code ')
  } finally {
    errors.mockRestore()
  }
})

test("the arguments of extractCoverArt equal legacy's", async () => {
  const Ffmpeg = (await import('../../../legacy/server/libs/fluentFfmpeg')).default as (input: string) => {
    addOption(o: string[]): void
    output(o: string): void
    _getArguments(): string[]
  }
  const dir = await tempDir()
  const [input, output] = [TINY_M4B, join(dir, "it's #1 cover.jpg")]
  const legacy = Ffmpeg(input)
  legacy.addOption(['-map 0:v:0', '-frames:v 1']) // ffmpegHelpers.js:57-58
  legacy.output(output)
  const calls = spyOn(runner, 'ffmpeg')
  try {
    await runner.extractCoverArt(input, output)
    expect(calls.mock.calls[0]![0]).toEqual(legacy._getArguments())
  } finally {
    calls.mockRestore()
  }
})

const ON_PATH = { ffmpeg: Bun.which('ffmpeg'), ffprobe: Bun.which('ffprobe') }

/** Runs `start()` on a fresh runner and answers the log lines it wrote, as `[level, message]`. */
async function startLogs(env: Record<string, string | undefined>) {
  const lines: [string, unknown][] = []
  const spies = (['info', 'error', 'fatal'] as const).map((level) => spyOn(logger, level).mockImplementation((...args: unknown[]) => void lines.push([level, args[0]])))
  const subject = runnerWith(env)
  try {
    return { subject, lines, error: await subject.start().then(() => null, (e: Error) => e) }
  } finally {
    for (const spy of spies) spy.mockRestore()
  }
}

test('start logs where it found ffmpeg and ffprobe and keeps those paths', async () => {
  const { subject, lines, error } = await startLogs({})
  expect(error).toBeNull()
  expect(lines).toEqual([
    ['info', `[BinaryManager] Found valid executable ffmpeg at ${subject.ffmpegPath}`],
    ...(process.env.FFMPEG_PATH ? [] : [['info', '[BinaryManager] Updating process.env.FFMPEG_PATH'] as [string, string]]),
    ['info', `[BinaryManager] Found valid executable ffprobe at ${subject.ffprobePath}`],
    ...(process.env.FFPROBE_PATH ? [] : [['info', '[BinaryManager] Updating process.env.FFPROBE_PATH'] as [string, string]])
  ])
})

// Legacy `Binary.find`: an env path whose file does not exist falls through to PATH, and the env var is rewritten.
test.skipIf(!ON_PATH.ffmpeg || !ON_PATH.ffprobe)('a set but missing FFMPEG_PATH / FFPROBE_PATH falls back to PATH', async () => {
  const { subject, lines, error } = await startLogs({ FFMPEG_PATH: '/nonexistent/ffmpeg', FFPROBE_PATH: '/nonexistent/ffprobe' })
  expect(error).toBeNull()
  expect(lines).toEqual([
    ['info', `[BinaryManager] Found valid executable ffmpeg at ${ON_PATH.ffmpeg}`],
    ['info', '[BinaryManager] Updating process.env.FFMPEG_PATH'],
    ['info', `[BinaryManager] Found valid executable ffprobe at ${ON_PATH.ffprobe}`],
    ['info', '[BinaryManager] Updating process.env.FFPROBE_PATH']
  ])
  expect([subject.ffmpegPath, subject.ffprobePath]).toEqual([ON_PATH.ffmpeg!, ON_PATH.ffprobe!])
})

test('a binary found nowhere logs an error naming it and start still resolves', async () => {
  // Bun.which reads the PATH the process started with: run start() in a child whose PATH is empty.
  const src = (f: string) => JSON.stringify(join(import.meta.dir, '../../src', f))
  const script = `import { FfmpegRunner } from ${src('media/ffmpeg.ts')}; import { loadConfig } from ${src('config.ts')}
await new FfmpegRunner({ config: loadConfig({ FFMPEG_PATH: '/nonexistent/ffmpeg' }) }).start(); console.log('resolved')`
  const proc = Bun.spawn([process.execPath, '-e', script], { env: { PATH: '' }, stdout: 'pipe', stderr: 'pipe' })
  const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  const lines = (stdout + stderr).split('\n').map((l) => l.replace(/^\[[^\]]+\] /, '')).filter(Boolean)
  expect(lines.sort()).toEqual([
    'ERROR: [BinaryManager] Failed to find or install required binaries: ffmpeg, ffprobe',
    'INFO: [BinaryManager] ffmpeg not found or not a valid version',
    'INFO: [BinaryManager] ffprobe not found or not a valid version',
    'resolved'
  ])
})

test('SKIP_BINARIES_CHECK=1 logs the skip line, looks nothing up and uses the env paths', async () => {
  const { subject, lines, error } = await startLogs({ SKIP_BINARIES_CHECK: '1', FFMPEG_PATH: '/opt/ff/ffmpeg', FFPROBE_PATH: '/opt/ff/ffprobe' })
  expect(error).toBeNull()
  expect(lines).toEqual([['info', '[BinaryManager] Skipping check for binaries']])
  expect([subject.ffmpegPath, subject.ffprobePath]).toEqual(['/opt/ff/ffmpeg', '/opt/ff/ffprobe'])
})

test('SKIP_BINARIES_CHECK=1 with an env path unset fails the start with legacy fatal line', async () => {
  for (const [env, variable] of [
    [{ FFMPEG_PATH: undefined, FFPROBE_PATH: undefined }, 'FFMPEG_PATH'],
    [{ FFMPEG_PATH: '/opt/ff/ffmpeg', FFPROBE_PATH: undefined }, 'FFPROBE_PATH']
  ] as const) {
    const { lines, error } = await startLogs({ SKIP_BINARIES_CHECK: '1', ...env })
    const message = `[BinaryManager] Environment variable ${variable} must be set`
    expect(lines).toEqual([['fatal', message]])
    expect(error?.message).toBe(message)
  }
})

test('before start, paths come from the env, else PATH', () => {
  expect(runnerWith({ FFMPEG_PATH: '/opt/ff/ffmpeg', FFPROBE_PATH: '/opt/ff/ffprobe' })).toMatchObject({ ffmpegPath: '/opt/ff/ffmpeg', ffprobePath: '/opt/ff/ffprobe' })
  if (ON_PATH.ffmpeg) expect(runnerWith({ FFMPEG_PATH: undefined }).ffmpegPath).toBe(ON_PATH.ffmpeg)
})
