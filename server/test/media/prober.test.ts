import { describe, expect, setDefaultTimeout, spyOn, test } from 'bun:test'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../../src/config'
import { logger } from '../../src/lib/logger'
import { FfmpegRunner } from '../../src/media/ffmpeg'
import { MediaProbeData } from '../../src/media/media-probe-data'
import { probe, rawProbe } from '../../src/media/prober'

setDefaultTimeout(30_000) // the first run of a cold ffprobe binary can take longer than Bun's 5 s

// Legacy's prober is the oracle: run on the same file in the same test (it reads FFPROBE_PATH, else `ffprobe` on PATH, like the runner).
// @ts-expect-error legacy CommonJS, no types
const legacy = (await import('../../../legacy/server/utils/prober')).default as {
  probe(file: string, verbose?: boolean): Promise<unknown>
  rawProbe(file: string): Promise<unknown>
}
const FIXTURES = join(import.meta.dir, '../fixtures/media')
const TINY_MP3 = join(FIXTURES, 'tiny.mp3')
const TINY_M4B = join(FIXTURES, 'tiny-chapters.m4b')
const runner = new FfmpegRunner({ config: loadConfig({ FFMPEG_PATH: process.env.FFMPEG_PATH, FFPROBE_PATH: process.env.FFPROBE_PATH }) })
const plain = (x: unknown) => JSON.parse(JSON.stringify(x))
const fakeRunner = (json: Record<string, unknown>) => ({ ffprobeJson: async () => json }) as unknown as FfmpegRunner

/** Legacy's verbose probe logs the tags through its own Logger (console.debug): keep the test output clean. */
async function quietly<T>(fn: () => Promise<T>): Promise<T> {
  const debug = spyOn(console, 'debug').mockImplementation(() => {})
  try {
    return await fn()
  } finally {
    debug.mockRestore()
  }
}

for (const file of [TINY_MP3, TINY_M4B]) {
  const name = file.split('/').pop()
  test(`probe equals legacy's for ${name}`, async () => {
    const probed = await probe(runner, file)
    expect(probed).toBeInstanceOf(MediaProbeData)
    expect(plain(probed)).toEqual(plain(await legacy.probe(file)))
  })

  test(`probe equals legacy's for ${name} with verbose = true`, async () => {
    const probed = await quietly(() => probe(runner, file, true))
    expect(plain(probed)).toEqual(plain(await quietly(() => legacy.probe(file, true))))
  })

  test(`rawProbe equals legacy's for ${name}`, async () => {
    expect(plain(await rawProbe(runner, file))).toEqual(plain(await legacy.rawProbe(file)))
  })
}

test('probe reads tags, track and chapters like legacy', async () => {
  const mp3 = (await probe(runner, TINY_MP3)) as MediaProbeData
  expect(mp3.audioMetaTags!.toJSON()).toMatchObject({ tagTitle: 'Tiny', tagArtist: 'Fixture', tagTrack: '1/2' })
  expect([mp3.audioMetaTags!.trackNumber, mp3.audioMetaTags!.trackTotal, mp3.audioMetaTags!.discNumber]).toEqual([1, 2, null])
  const m4b = (await probe(runner, TINY_M4B)) as MediaProbeData
  expect(m4b.embeddedCoverArt).toBe('png')
  expect(m4b.chapters).toEqual([
    { start: 0, end: 1, title: 'Chapter 1', id: 0 },
    { start: 1, end: 2, title: 'Chapter 2', id: 1 }
  ])
})

test('a text file and a missing file answer the same { error } as legacy', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'abs-prober-'))
  const text = join(dir, 'notes.txt')
  await writeFile(text, 'not media\n')
  const missing = join(dir, 'missing.mp3')
  for (const file of [text, missing]) {
    const probed = await probe(runner, file)
    expect(probed).toHaveProperty('error')
    expect(plain(probed)).toEqual(plain(await legacy.probe(file)))
    expect(plain(await rawProbe(runner, file))).toEqual(plain(await legacy.rawProbe(file)))
  }
})

test('a file with no audio or video stream answers legacy text', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'abs-prober-'))
  const srt = join(dir, 'subs.srt')
  await writeFile(srt, '1\n00:00:00,000 --> 00:00:01,000\nHello\n')
  expect(await probe(runner, srt)).toEqual({ error: 'Invalid media file: no audio or video streams found' })
  expect(plain(await probe(runner, srt))).toEqual(plain(await legacy.probe(srt)))
})

test('probe answers Probe Failed when the ffprobe output cannot be parsed (logged like legacy)', async () => {
  const raw = spyOn(logger, 'raw').mockImplementation(() => {})
  try {
    expect(await probe(fakeRunner({ streams: [] }), 'x.mp3')).toEqual({ error: 'Probe Failed' })
    expect(raw.mock.calls[0]!.slice(0, 2)).toEqual(['error', 'Parse failed'])
  } finally {
    raw.mockRestore()
  }
})

// Legacy `MediaProbeData.setData` reads `audioStream.bit_rate` with no audio stream: the TypeError lands in probe's catch.
test('a video-only file answers the error thrown by setData, as legacy', async () => {
  const probed = await probe(fakeRunner({ format: { format_name: 'mjpeg' }, streams: [{ index: 0, codec_type: 'video', codec_name: 'mjpeg' }] }), 'x.jpg')
  expect((probed as { error: unknown }).error).toBeInstanceOf(TypeError)
})

test('probe and rawProbe answer { error } when ffprobe cannot run', async () => {
  const broken = new FfmpegRunner({ config: loadConfig({ FFPROBE_PATH: '/nonexistent/ffprobe' }) })
  expect((await probe(broken, TINY_MP3)) as object).toHaveProperty('error')
  expect((await rawProbe(broken, TINY_MP3)) as object).toHaveProperty('error')
})

const probedTags = async (tags: Record<string, string>, format_name = 'mp3') => {
  const json = { format: { format_name, tags }, streams: [{ index: 0, codec_type: 'audio', codec_name: 'x' }] }
  return ((await probe(fakeRunner(json), 'x')) as MediaProbeData).audioMetaTags!.toJSON()
}

// Difference (porting/media.md, upstream #2471): the names Mp3tag gives mvnm and mvin.
test('movementname and movement are the last names for series and series part', async () => {
  expect(await probedTags({ MOVEMENTNAME: 'Saga', MOVEMENT: '2' })).toEqual({ tagSeries: 'Saga', tagSeriesPart: '2' })
  expect(await probedTags({ MOVEMENTNAME: 'M', MOVEMENT: '9', MVNM: 'Saga', MVIN: '2' })).toEqual({ tagSeries: 'Saga', tagSeriesPart: '2' })
  expect(await probedTags({ MOVEMENTNAME: 'M', MOVEMENT: '9', series: 'Saga', PART: '2' })).toEqual({ tagSeries: 'Saga', tagSeriesPart: '2' })
})

// Difference (porting/media.md): FFmpeg 9.1 adds the language of an ID3 comment to its name, and before it the description if there is one.
test('a comment is found with and without its language in the name', async () => {
  const comment = async (tags: Record<string, string>) => (await probedTags(tags)).tagComment
  expect(await comment({ comment: 'plain' })).toBe('plain')
  expect(await comment({ 'comment-eng': 'with language' })).toBe('with language')
  expect(await comment({ 'comment-   ': 'three spaces' })).toBe('three spaces')
  expect(await comment({ 'comment-deu': 'first', 'comment-eng': 'second' })).toBe('first')
  expect(await comment({ 'comment-eng': 'with language', comment: 'plain' })).toBe('plain')
  expect(await comment({ 'comment-iTunNORM-eng': '0000' })).toBeUndefined()
})

// Difference (porting/media.md, upstream #5250).
describe('explicit and abridged tags', () => {
  test('ITUNESADVISORY and ABRIDGED', async () => {
    expect(await probedTags({ ITUNESADVISORY: '1', ABRIDGED: 'Yes' })).toEqual({ tagItunesAdvisory: '1', tagAbridged: 'Yes' })
    expect(await probedTags({ itunesadvisory: '0', abridged: '0' })).toEqual({ tagItunesAdvisory: '0', tagAbridged: '0' })
  })

  test('an mp4 file keeps it in the rtng atom, which ffprobe names "rating"; elsewhere a rating is a number of stars', async () => {
    const mp4 = 'mov,mp4,m4a,3gp,3g2,mj2'
    expect(await probedTags({ rating: '1' }, mp4)).toEqual({ tagItunesAdvisory: '1' })
    expect(await probedTags({ RATING: '1' }, mp4)).toEqual({})
    expect(await probedTags({ rating: '1' }, 'flac')).toEqual({})
  })

  // Difference (porting/media.md, upstream #5670).
  test('a real m4b with an rtng atom and the series atoms mvnm and mvin', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'abs-prober-'))
    const file = join(dir, 'book.m4b')
    // ffmpeg does not write these atoms: write others of the same kind and rename them.
    expect((await runner.ffmpeg(['-i', TINY_MP3, '-metadata', 'hd_video=1', '-metadata', 'composer=Saga', '-metadata', 'grouping=2', file])).code).toBe(0)
    const bytes = await readFile(file)
    for (const [written, wanted] of [['hdvd', 'rtng'], ['\xa9wrt', 'mvnm'], ['\xa9grp', 'mvin']] as const) {
      const atom = bytes.indexOf(written, 0, 'latin1')
      expect(atom).toBeGreaterThan(0)
      bytes.write(wanted, atom)
    }
    await writeFile(file, bytes)
    expect(((await probe(runner, file)) as MediaProbeData).audioMetaTags!.toJSON()).toMatchObject({ tagTitle: 'Tiny', tagItunesAdvisory: '1', tagSeries: 'Saga', tagSeriesPart: '2' })
  })
})
