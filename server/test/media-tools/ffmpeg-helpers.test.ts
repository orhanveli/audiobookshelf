import { afterEach, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from 'bun:test'
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { loadConfig } from '../../src/config'
import { shouldIgnoreFile } from '../../src/lib/file-ignore'
import { type FfmpegResult, FfmpegRunner, type FfmpegRunOptions } from '../../src/media/ffmpeg'
import { rawProbe } from '../../src/media/prober'
import { writeFFMetadataFile } from '../../src/media-tools/ffmetadata'
import type { EncodeOptions } from '../../src/media-tools/encode-options'
import { type ConcatTrack, concatFileContent, type EmbedInput, embedArgs, embedFile, embedTempPath, escapeSingleQuotes, fluentErrorMessage, mergeArgs, mergeAudioFiles, type MergeTrack, writeConcatFile } from '../../src/media-tools/ffmpeg-helpers'
import { recordLegacyFfmpeg } from './legacy-args'

// @ts-expect-error legacy CommonJS, no types
const legacy = (await import('../../../legacy/server/utils/ffmpegHelpers')).default as {
  writeConcatFile(tracks: ConcatTrack[], outputPath: string, startTime?: number): Promise<number | null>
  addCoverAndMetadataToFile(audioFilePath: string, coverFilePath: string | null, metadataFilePath: string, track: number | null, mimeType: string | null, progressCB: null, ffmpeg: undefined, copyFunc: () => Promise<void>): Promise<void>
  mergeAudioFiles(tracks: MergeTrack[], duration: number, itemCachePath: string, outputFilePath: string, options: Partial<EncodeOptions>): Promise<void>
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
    test(`${label}: equals legacy addCoverAndMetadataToFile's fluent arguments but for the dot of the temp file`, async () => {
      const recorded = await recordLegacyFfmpeg(() => legacy.addCoverAndMetadataToFile(input.audioFilePath, input.coverFilePath, input.metadataFilePath, input.track, input.mimeType, null, undefined, async () => {}))
      const name = basename(recorded[0]!.at(-1)!)
      expect(recorded).toEqual([[...embedArgs(input).slice(0, -1), join('/books', name)]])
      expect(embedArgs(input).at(-1)).toBe(`/books/.${name}`)
    })
  }

  // Upstream #4505: the Nero list holds 255 chapters at most, and players that find one ignore the complete QuickTime list.
  test('an mp4 with more than 255 chapters gets no Nero chapter list (not as legacy)', () => {
    const input: EmbedInput = { audioFilePath: '/books/x.m4b', coverFilePath: null, metadataFilePath: '/cache/ffmetadata.txt', track: 1, mimeType: 'audio/mp4' }
    expect(embedArgs({ ...input, chapterCount: 255 })).toEqual(embedArgs(input))
    expect(embedArgs({ ...input, mimeType: 'audio/mpeg', chapterCount: 256 })).toEqual(embedArgs({ ...input, mimeType: 'audio/mpeg' }))
    const args = embedArgs({ ...input, chapterCount: 256 })
    expect(args.slice(args.indexOf('-f'), args.indexOf('-f') + 4)).toEqual(['-f', 'mp4', '-movflags', 'disable_chpl'])
    expect(args.filter((arg) => arg !== '-movflags' && arg !== 'disable_chpl')).toEqual(embedArgs(input))
  })

  test('embedTempPath is <dir>/.<base>.tmp<ext>: a file that scans ignore, also for the longest name', () => {
    expect(embedTempPath("/books/-it's ü #1.m4b")).toBe("/books/.-it's ü #1.tmp.m4b")
    expect(embedTempPath('/books/noext')).toBe('/books/.noext.tmp')
    const long = basename(embedTempPath(`/books/${'x'.repeat(251)}.mp3`))
    expect(long).toMatch(/^\.x+\.tmp\.mp3$/)
    expect(long.length).toBeLessThanOrEqual(255)
    expect(shouldIgnoreFile(embedTempPath('/books/01.mp3'))).toBe('dotfile')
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

  test('embeds the metadata and the cover: same mode, no temp file left', async () => {
    const input = await prepare()
    chmodSync(input.audioFilePath, 0o640)
    const percents: number[] = []
    await embedFile(runner, input, 2, (p) => percents.push(p)) // tiny.mp3 lasts 2 s
    expect(statSync(input.audioFilePath).mode & 0o777).toBe(0o640)
    expect(readdirSync(dir).sort()).toEqual(["-it's ü #1.mp3", 'cover.jpg', 'ffmetadata.txt'])
    const probed = (await rawProbe(runner, input.audioFilePath)) as { format: { tags: Record<string, string> }; streams: Array<{ codec_type: string; disposition: { attached_pic: number } }> }
    expect(probed.format.tags.title).toBe("Embedded ü; #1 = it's")
    expect(probed.streams.some((s) => s.codec_type === 'video' && s.disposition.attached_pic === 1)).toBe(true)
    expect(percents.at(-1)).toBeCloseTo(100, -1) // within 5: the last timemark is one mp3 frame past 2 s
  })

  // Upstream #4505
  test('300 chapters in an m4b: all in the QuickTime list, no Nero list', async () => {
    const audioFilePath = join(dir, 'book.m4b')
    expect((await runner.ffmpeg(['-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono', '-t', '4', '-c:a', 'aac', audioFilePath])).code).toBe(0)
    const chapters = Array.from({ length: 300 }, (_, id) => ({ id, start: id / 100, end: (id + 1) / 100, title: `Chapter ${id}` }))
    const metadataFilePath = join(dir, 'ffmetadata.txt')
    expect(await writeFFMetadataFile({ title: 'Long' }, chapters, metadataFilePath)).toBe(true)
    await embedFile(runner, { audioFilePath, coverFilePath: null, metadataFilePath, track: 1, mimeType: 'audio/mp4', chapterCount: chapters.length }, 4, null)
    expect(((await rawProbe(runner, audioFilePath)) as { chapters: unknown[] }).chapters).toHaveLength(300)
    expect(readFileSync(audioFilePath).includes('chpl')).toBe(false)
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

  /** `embedFile`'s error message, or null, when `rename` fails with `code` for the calls `when` picks. */
  async function embedWithFsError(input: EmbedInput, code: string, when: (from: string, to: string) => boolean) {
    const rename = fsPromises.rename
    const spy = spyOn(fsPromises, 'rename').mockImplementation(async (from, to) => {
      if (when(String(from), String(to))) throw Object.assign(new Error(code), { code })
      return rename(from, to)
    })
    try {
      return await embedFile(runner, input, 2, null).then(() => null, (e: Error) => e.message)
    } finally {
      spy.mockRestore()
    }
  }

  test('the original is only ever replaced by a rename: when that fails it is whole, and the temp file is gone', async () => {
    const input = await prepare()
    const before = readFileSync(input.audioFilePath)
    expect(await embedWithFsError(input, 'EACCES', () => true)).toBe('EACCES')
    expect(readFileSync(input.audioFilePath).equals(before)).toBe(true)
    expect(readdirSync(dir).sort()).toEqual(["-it's ü #1.mp3", 'cover.jpg', 'ffmetadata.txt'])
  })

  test('a mount that removes the original and then fails the rename: the temp file is the only copy and stays', async () => {
    const input = await prepare()
    const spy = spyOn(fsPromises, 'rename').mockImplementation(async (_from, to) => {
      rmSync(String(to))
      throw Object.assign(new Error('EIO'), { code: 'EIO' })
    })
    try {
      expect(((await embedFile(runner, input, 2, null).catch((e: Error) => e)) as Error).message).toBe('EIO')
    } finally {
      spy.mockRestore()
    }
    expect(readdirSync(dir)).toContain(".-it's ü #1.tmp.mp3")
  })

  test('a full disk that ffmpeg reports with exit code 0 leaves the original whole', async () => {
    const input = await prepare()
    const before = readFileSync(input.audioFilePath)
    for (const line of ["Error writing trailer of /books/x.tmp.mp3: No space left on device", 'Error closing file /books/x.tmp.mp3: No space left on device', 'av_interleaved_write_frame(): No space left on device', '[out#0/mp4 @ 0x5581] Error writing trailer: No space left on device', '[out#0/mp4 @ 0x5581] Error closing file: No space left on device']) {
      const fake = {
        ffmpeg: async (args: string[], opts: FfmpegRunOptions = {}) => {
          writeFileSync(args.at(-1)!, 'half')
          opts.onStderrLine?.(line)
          opts.onStderrLine?.('size=       1kB time=00:00:02.00 bitrate=   1.0kbits/s speed=   1x')
          return { code: 0, killed: false, signal: null, stderrTail: [] }
        }
      } as unknown as FfmpegRunner
      const error = await embedFile(fake, input, 2, null).catch((e: Error) => e)
      expect((error as Error).message).toBe(line)
      expect(readFileSync(input.audioFilePath).equals(before)).toBe(true)
      expect(readdirSync(dir)).toHaveLength(3)
    }
  })

  test.each([
    ['a server that may not give files away keeps the group', false],
    ['root keeps owner and group', true]
  ])('%s, and sets the mode after them', async (_label, isRoot) => {
    const input = await prepare()
    chmodSync(input.audioFilePath, 0o660)
    const own = statSync(input.audioFilePath)
    const foreignUid = own.uid + 1
    const foreignGid = own.gid + 1
    const target = realpathSync(input.audioFilePath)
    const { stat, chmod } = fsPromises
    const calls: unknown[][] = []
    const spies = [
      spyOn(fsPromises, 'stat').mockImplementation((async (path: string) => {
        const stats = await stat(path)
        return path === target ? Object.assign(stats, { uid: foreignUid, gid: foreignGid }) : stats
      }) as never),
      spyOn(fsPromises, 'chown').mockImplementation(async (_path, uid, gid) => {
        calls.push(['chown', uid, gid])
        if (!isRoot && uid !== own.uid) throw Object.assign(new Error('EPERM'), { code: 'EPERM', syscall: 'chown' })
      }),
      spyOn(fsPromises, 'chmod').mockImplementation(async (path, mode) => {
        calls.push(['chmod', mode])
        return chmod(path, mode)
      })
    ]
    try {
      await embedFile(runner, input, 2, null)
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
    expect(calls).toEqual([['chown', foreignUid, foreignGid], ...(isRoot ? [] : [['chown', own.uid, foreignGid]]), ['chmod', 0o660]])
    expect(statSync(input.audioFilePath).mode & 0o777).toBe(0o660)
  })

  test('a library file that has the name of the temp file is not touched', async () => {
    const input = await prepare()
    writeFileSync(embedTempPath(input.audioFilePath), 'someone else')
    await embedFile(runner, input, 2, null)
    expect(readFileSync(embedTempPath(input.audioFilePath), 'utf8')).toBe('someone else')
    expect(readdirSync(dir)).toHaveLength(4)
    expect(((await rawProbe(runner, input.audioFilePath)) as { format: { tags: { title: string } } }).format.tags.title).toBe("Embedded ü; #1 = it's")
  })

  test.each(['the same volume', 'another volume'])('an audio file that is a symlink to %s: the file it points to gets the metadata, the link stays', async (volume) => {
    const input = await prepare()
    const elsewhere = mkdtempSync(join(dir, 'elsewhere-'))
    const real = join(elsewhere, 'real.mp3')
    renameSync(input.audioFilePath, real)
    symlinkSync(real, input.audioFilePath)
    const target = realpathSync(real)
    const crossesVolume = (from: string, to: string) => volume === 'another volume' && to === target && dirname(from) === dir
    expect(await embedWithFsError(input, 'EXDEV', crossesVolume)).toBeNull()
    expect(lstatSync(input.audioFilePath).isSymbolicLink()).toBe(true)
    expect(((await rawProbe(runner, real)) as { format: { tags: { title: string } } }).format.tags.title).toBe("Embedded ü; #1 = it's")
    expect(readdirSync(elsewhere)).toEqual(['real.mp3'])
    expect(readdirSync(dir)).toHaveLength(4)
  })
})

const track = (index: number, path: string, ext: string): MergeTrack => ({ index, duration: 10, metadata: { path, ext } })

describe('mergeArgs', () => {
  const inputs: Array<[string, MergeTrack[]]> = [
    ['one m4b track', [track(1, "/books/-it's ü #1.M4B", '.M4B')]],
    ['one mp3 track', [track(1, '/books/a; b=c.mp3', '.mp3')]],
    ['two mp3 tracks', [track(1, '/books/01.mp3', '.mp3'), track(2, '/books/02.mp3', '.mp3')]]
  ]
  const defaults: EncodeOptions = { bitrate: '128k', codec: 'aac', channels: '2' }
  const custom: EncodeOptions = { bitrate: '64k', codec: 'opus', channels: '1' }
  for (const [label, tracks] of inputs) {
    for (const [optionsLabel, sent, options] of [
      ['defaults', {}, defaults],
      ['custom options', custom, custom]
    ] as const) {
      test(`${label}, ${optionsLabel}: equals legacy mergeAudioFiles' fluent arguments`, async () => {
        const outputFilePath = join(dir, 'My Book.m4b')
        const recorded = await recordLegacyFfmpeg(() => legacy.mergeAudioFiles(tracks, 20, dir, outputFilePath, sent))
        const concatFilePath = tracks.length > 1 ? join(dir, 'files.txt') : null
        expect(recorded).toEqual([mergeArgs({ tracks, concatFilePath, outputFilePath, options })])
      })
    }
  }
})

describe('mergeAudioFiles (fake runner)', () => {
  const tracks = [track(1, "/books/it's 1.mp3", '.mp3'), track(2, '/books/02.mp3', '.mp3')]
  const options: EncodeOptions = { bitrate: '128k', codec: 'aac', channels: '2' }

  async function run(answer: () => FfmpegResult, duration = 20) {
    const seen = { concat: '', percents: [] as number[] }
    const fake = {
      ffmpeg: async (_args: string[], opts: FfmpegRunOptions = {}) => {
        seen.concat = readFileSync(join(dir, 'files.txt'), 'utf8')
        opts.onStderrLine?.('Error opening output file')
        for (const seconds of [0, 5]) opts.onProgress?.({ timemark: '00:00:01', seconds, targetSize: 0 })
        return answer()
      }
    } as unknown as FfmpegRunner
    const error = await mergeAudioFiles(fake, tracks, duration, dir, join(dir, 'out.m4b'), options, (p) => seen.percents.push(p)).then(
      () => null,
      (e: Error) => e.message
    )
    return { ...seen, error, concatLeft: existsSync(join(dir, 'files.txt')) }
  }

  test('success: the concat list is there while ffmpeg runs, then removed; percent is seconds over the duration', async () => {
    const ok = await run(() => ({ code: 0, killed: false, signal: null, stderrTail: [] }))
    expect(ok).toEqual({ concat: concatFileContent(tracks).content, percents: [0, 25], error: null, concatLeft: false })
  })

  test('an unknown duration reports no percent', async () => {
    expect((await run(() => ({ code: 0, killed: false, signal: null, stderrTail: [] }), 0)).percents).toEqual([])
  })

  test('failure, kill by the runner, kill from outside, spawn failure: rejected with the concat list removed', async () => {
    const failures: Array<[() => FfmpegResult, string]> = [
      [() => ({ code: 1, killed: false, signal: null, stderrTail: [] }), 'ffmpeg exited with code 1: Error opening output file'],
      [() => ({ code: null, killed: true, signal: 'SIGKILL', stderrTail: [] }), 'FFMPEG_CANCELED'],
      [() => ({ code: null, killed: false, signal: 'SIGKILL', stderrTail: [] }), 'ffmpeg was killed with signal SIGKILL'],
      [
        () => {
          throw new Error('spawn ENOENT')
        },
        'spawn ENOENT'
      ]
    ]
    for (const [answer, message] of failures) expect(await run(answer)).toMatchObject({ error: message, concatLeft: false })
  })

  test('a concat list that cannot be written fails before ffmpeg runs', async () => {
    const fake = { ffmpeg: () => Promise.reject(new Error('ran')) } as unknown as FfmpegRunner
    const error = await mergeAudioFiles(fake, tracks, 20, join(dir, 'missing'), join(dir, 'out.m4b'), options, null).catch((e: Error) => e)
    expect((error as Error).message).toBe('Failed to write concat file')
  })
})
