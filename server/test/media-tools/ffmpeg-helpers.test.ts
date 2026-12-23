import { afterEach, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from 'bun:test'
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../../src/config'
import { type FfmpegResult, FfmpegRunner, type FfmpegRunOptions } from '../../src/media/ffmpeg'
import { rawProbe } from '../../src/media/prober'
import { writeFFMetadataFile } from '../../src/media-tools/ffmetadata'
import { type ConcatTrack, concatFileContent, type EmbedInput, embedArgs, embedFile, embedTempPath, escapeSingleQuotes, fluentErrorMessage, writeConcatFile } from '../../src/media-tools/ffmpeg-helpers'
import { recordLegacyFfmpeg } from './legacy-args'

// @ts-expect-error legacy CommonJS, no types
const legacy = (await import('../../../legacy/server/utils/ffmpegHelpers')).default as {
  writeConcatFile(tracks: ConcatTrack[], outputPath: string, startTime?: number): Promise<number | null>
  addCoverAndMetadataToFile(audioFilePath: string, coverFilePath: string | null, metadataFilePath: string, track: number | null, mimeType: string | null, progressCB: null, ffmpeg: undefined, copyFunc: () => Promise<void>): Promise<void>
}

setDefaultTimeout(30_000) // the first run of a cold ffmpeg binary can take longer than Bun's 5 s

const TINY_MP3 = join(import.meta.dir, '../fixtures/media/tiny.mp3')
const runner = new FfmpegRunner({ config: loadConfig({ FFMPEG_PATH: process.env.FFMPEG_PATH, FFPROBE_PATH: process.env.FFPROBE_PATH }) })

let dir: string
let quiet: ReturnType<typeof spyOn>[]
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'abs-ffmpeg-helpers-'))
  quiet = (['log', 'debug', 'info', 'error'] as const).map((m) => spyOn(console, m).mockImplementation(() => {}))
})
afterEach(() => {
  for (const s of quiet) s.mockRestore()
  rmSync(dir, { recursive: true, force: true })
})

describe('concat file', () => {
  const tracks: ConcatTrack[] = [
    { index: 1, duration: 10.5, metadata: { path: "/books/it's.mp3" } },
    { index: 2, duration: 20.25, metadata: { path: '/books/-lead.mp3' } },
    { index: 3, duration: 30, metadata: { path: '/books/ü #1.mp3' } }
  ]

  for (const [label, startTime] of [
    ['startTime 0', 0],
    ['startTime inside track 2', 15],
    ['startTime past the end', 1000],
    ['startTime omitted', undefined]
  ] as const) {
    test(`${label}: content and firstTrackStartTime equal legacy writeConcatFile's`, async () => {
      const legacyPath = join(dir, 'legacy-concat.txt')
      const firstTrackStartTime = await legacy.writeConcatFile(tracks, legacyPath, startTime)
      expect(concatFileContent(tracks, startTime)).toEqual({ content: readFileSync(legacyPath, 'utf8'), firstTrackStartTime: firstTrackStartTime! })

      const ourPath = join(dir, 'concat.txt')
      expect(await writeConcatFile(tracks, ourPath, startTime)).toBe(firstTrackStartTime)
      expect(readFileSync(ourPath, 'utf8')).toBe(readFileSync(legacyPath, 'utf8'))
    })
  }

  test('a write into a missing directory answers null, as legacy', async () => {
    const path = join(dir, 'missing', 'concat.txt')
    expect(await legacy.writeConcatFile(tracks, path)).toBeNull()
    expect(await writeConcatFile(tracks, path)).toBeNull()
  })

  test("escapeSingleQuotes turns ' into '\\''", () => {
    expect(escapeSingleQuotes("/a/it's 'x'.mp3")).toBe("/a/it'\\''s '\\''x'\\''.mp3")
  })
})

describe('embedArgs', () => {
  const cases: Array<[string, EmbedInput]> = [
    ['mp4 + jpg cover, track 3', { audioFilePath: "/books/-it's ü #1.m4b", coverFilePath: '/books/cover.jpg', metadataFilePath: '/cache/items/li_1/ffmetadata.txt', track: 3, mimeType: 'audio/mp4' }],
    ['mp3 + webp cover', { audioFilePath: '/books/a; b=c #1.mp3', coverFilePath: '/books/Cover.WEBP', metadataFilePath: '/cache/ffmetadata.txt', track: 1, mimeType: 'audio/mpeg' }],
    ['no cover, track null', { audioFilePath: '/books/x.flac', coverFilePath: null, metadataFilePath: '/cache/ffmetadata.txt', track: null, mimeType: 'audio/flac' }],
    ['track NaN', { audioFilePath: '/books/x.mp3', coverFilePath: null, metadataFilePath: '/cache/ffmetadata.txt', track: Number.NaN, mimeType: 'audio/mpeg' }],
    ['track 0, mimeType null', { audioFilePath: '/books/noext', coverFilePath: '/c.png', metadataFilePath: '/cache/ffmetadata.txt', track: 0, mimeType: null }]
  ]
  for (const [label, input] of cases) {
    test(`${label}: equals legacy addCoverAndMetadataToFile's fluent arguments`, async () => {
      const recorded = await recordLegacyFfmpeg(() => legacy.addCoverAndMetadataToFile(input.audioFilePath, input.coverFilePath, input.metadataFilePath, input.track, input.mimeType, null, undefined, async () => {}))
      expect(recorded).toEqual([embedArgs(input)])
    })
  }

  test('embedTempPath is <dir>/<base>.tmp<ext>', () => {
    expect(embedTempPath("/books/-it's ü #1.m4b")).toBe("/books/-it's ü #1.tmp.m4b")
    expect(embedTempPath('/books/noext')).toBe('/books/noext.tmp')
  })
})

describe('fluentErrorMessage', () => {
  test('a failed run: exit code and the last lines not starting with a space or [', () => {
    const lines = ['Input #0, mp3', '  Stream #0:0', '[aac @ 0x1] x', 'Error opening output files']
    expect(fluentErrorMessage({ code: 1, killed: false, signal: null, stderrTail: [] }, lines)).toBe('ffmpeg exited with code 1: Error opening output files')
  })
  test('a run ended by a signal, whoever sent it', () => {
    expect(fluentErrorMessage({ code: null, killed: true, signal: 'SIGKILL', stderrTail: [] }, [])).toBe('ffmpeg was killed with signal SIGKILL')
    expect(fluentErrorMessage({ code: null, killed: false, signal: 'SIGSEGV', stderrTail: [] }, ['x'])).toBe('ffmpeg was killed with signal SIGSEGV')
  })
  test('success → null', () => {
    expect(fluentErrorMessage({ code: 0, killed: false, signal: null, stderrTail: [] }, ['x'])).toBeNull()
  })
})

describe('embedFile (fake runner)', () => {
  const failed: FfmpegResult = { code: 1, killed: false, signal: null, stderrTail: [] }

  /** Runs embedFile on a runner that reports progress at `seconds` and answers `result`: the percents and the error message. */
  async function run(result: FfmpegResult, durationSeconds: number, seconds: number[]) {
    const fake = {
      ffmpeg: async (_args: string[], opts: FfmpegRunOptions = {}) => {
        for (const s of seconds) opts.onProgress?.({ timemark: '', seconds: s, targetSize: 0 })
        return result
      }
    } as unknown as FfmpegRunner
    const input: EmbedInput = { audioFilePath: '/books/x.mp3', coverFilePath: null, metadataFilePath: '/cache/ffmetadata.txt', track: null, mimeType: null }
    const percents: number[] = []
    const error = await embedFile(fake, input, durationSeconds, (p) => percents.push(p)).catch((e: Error) => e)
    return { percents, message: (error as Error).message }
  }

  test('percent is seconds over the duration, reported only when truthy', async () => {
    expect((await run(failed, 10, [0, Number.NaN, 5])).percents).toEqual([50])
  })

  test('an unknown duration (0) reports no percent', async () => {
    expect((await run(failed, 0, [0, 5])).percents).toEqual([])
  })

  test('SIGKILL from the runner is a cancel; from anyone else (OOM killer) a failure', async () => {
    expect((await run({ code: null, killed: true, signal: 'SIGKILL', stderrTail: [] }, 10, [])).message).toBe('FFMPEG_CANCELED')
    expect((await run({ code: null, killed: false, signal: 'SIGKILL', stderrTail: [] }, 10, [])).message).toBe('ffmpeg was killed with signal SIGKILL')
  })
})

describe('embedFile (real ffmpeg)', () => {
  async function prepare() {
    const audioFilePath = join(dir, "-it's ü #1.mp3")
    copyFileSync(TINY_MP3, audioFilePath)
    const coverFilePath = join(dir, 'cover.jpg')
    const made = await runner.ffmpeg(['-f', 'lavfi', '-i', 'color=c=red:s=16x16', '-frames:v', '1', coverFilePath])
    expect(made.code).toBe(0)
    const metadataFilePath = join(dir, 'ffmetadata.txt')
    expect(await writeFFMetadataFile({ title: "Embedded ü; #1 = it's" }, [{ id: 0, start: 0, end: 0.5, title: 'Chapter = 1' }], metadataFilePath)).toBe(true)
    const input: EmbedInput = { audioFilePath, coverFilePath, metadataFilePath, track: 1, mimeType: 'audio/mpeg' }
    return input
  }

  test('embeds the metadata and the cover in place: same inode, no temp file left', async () => {
    const input = await prepare()
    const inode = statSync(input.audioFilePath).ino
    const percents: number[] = []
    await embedFile(runner, input, 2, (p) => percents.push(p)) // tiny.mp3 lasts 2 s
    expect(statSync(input.audioFilePath).ino).toBe(inode)
    expect(readdirSync(dir).sort()).toEqual(["-it's ü #1.mp3", 'cover.jpg', 'ffmetadata.txt'])
    const probed = (await rawProbe(runner, input.audioFilePath)) as { format: { tags: Record<string, string> }; streams: Array<{ codec_type: string; disposition: { attached_pic: number } }> }
    expect(probed.format.tags.title).toBe("Embedded ü; #1 = it's")
    expect(probed.streams.some((s) => s.codec_type === 'video' && s.disposition.attached_pic === 1)).toBe(true)
    expect(percents.at(-1)).toBeCloseTo(100, -1) // within 5: the last timemark is one mp3 frame past 2 s
  })

  test('aborted → rejects FFMPEG_CANCELED and leaves the original untouched', async () => {
    const input = await prepare()
    const before = readFileSync(input.audioFilePath)
    const controller = new AbortController()
    controller.abort()
    const error = await embedFile(runner, input, 1, null, controller.signal).catch((e: unknown) => e)
    expect((error as Error).message).toBe('FFMPEG_CANCELED')
    expect(readFileSync(input.audioFilePath).equals(before)).toBe(true)
  })

  test('a failing run rejects with the fluent error text', async () => {
    const input = await prepare()
    const error = await embedFile(runner, { ...input, metadataFilePath: join(dir, 'missing.txt') }, 1, null).catch((e: unknown) => e)
    expect((error as Error).message).toStartWith('ffmpeg exited with code ')
    expect((error as Error).message).toContain('missing.txt')
  })
})
