import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { concatFileContent, streamArgs, streamAudioCodec } from '../../src/media-tools/ffmpeg-helpers'
import { recordLegacyFfmpeg } from './legacy-args'

interface LegacyStream {
  start(): Promise<void>
  generatePlaylist(): Promise<string>
  loop: ReturnType<typeof setInterval>
  segmentStartNumber: number
  mimeTypesToForceAAC: string[]
  codecsToForceAAC: string[]
}
// @ts-expect-error legacy CommonJS, no types
const LegacyStream = (await import('../../../legacy/server/objects/Stream')).default as new (id: string, streamsPath: string, user: { id: string }, item: unknown, episodeId: null, startTime: number, options?: { forceAAC?: boolean }) => LegacyStream

const id = '11111111-1111-4111-8111-111111111111'
const tracks = [
  { index: 1, duration: 60.5, mimeType: 'audio/mpeg', codec: 'mp3', bitRate: 64000, channels: 2, metadata: { path: "/books/-it's ü #1.mp3", ext: '.mp3' } },
  { index: 2, duration: 600, mimeType: 'audio/mpeg', codec: 'mp3', bitRate: 64000, channels: 2, metadata: { path: '/books/02.mp3', ext: '.mp3' } }
]
type Track = Omit<(typeof tracks)[number], 'bitRate' | 'channels'> & { bitRate: number | null; channels: number | null }

const dir = mkdtempSync(join(tmpdir(), 'abs-stream-args-'))
const nodeEnv = process.env.NODE_ENV
let quiet: ReturnType<typeof spyOn>[]
beforeEach(() => {
  quiet = (['log', 'debug', 'info', 'warn', 'error'] as const).map((m) => spyOn(console, m).mockImplementation(() => {}))
})
afterEach(() => {
  process.env.NODE_ENV = nodeEnv
  for (const s of quiet) s.mockRestore()
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const legacyStream = (list: Track[], startTime: number, options?: { forceAAC?: boolean }) =>
  new LegacyStream(id, dir, { id: 'u1' }, { isPodcast: false, media: { getPlaybackTitle: () => 'T', getPlaybackDuration: () => 660.5 }, getTrackList: () => list, toOldJSONExpanded: () => ({}) }, null, startTime, options)

describe('streamAudioCodec', () => {
  const { mimeTypesToForceAAC, codecsToForceAAC } = legacyStream(tracks, 0)

  test.each(mimeTypesToForceAAC)('mime type %s is encoded', (mimeType) => expect(streamAudioCodec(false, mimeType, 'x')).toBe('aac'))
  test.each(codecsToForceAAC)('codec %s is encoded', (codec) => expect(streamAudioCodec(false, 'audio/mp4', codec)).toBe('aac'))
  test('forceAAC is encoded, anything else is copied', () => {
    expect(streamAudioCodec(true, 'audio/mpeg', 'mp3')).toBe('aac')
    for (const mimeType of ['audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/x-matroska', null]) expect(streamAudioCodec(false, mimeType, 'aac')).toBe('copy')
    expect(streamAudioCodec(false, 'audio/mpeg', null)).toBe('copy')
  })
})

describe("streamArgs equals the arguments of legacy's Stream.start()", () => {
  const ac3 = (over: Partial<Track> = {}): Track[] => [{ ...tracks[0]!, codec: 'ac3', mimeType: 'audio/mp4', bitRate: 384000, channels: 6, ...over }, tracks[1]!]
  const cases: Array<[string, Track[], number, boolean, boolean]> = [
    ['start 0', tracks, 0, false, false],
    ['95 s, inside track 2 after the 30 s seek-back', tracks, 95.4567, false, false],
    ['start 20 s, the seek-back reaches 0', tracks, 20, false, false],
    ['ac3 with bit rate and channels', ac3(), 0, false, false],
    ['ac3 without channels', ac3({ channels: null }), 0, false, false],
    ['eac3 without a bit rate', ac3({ codec: 'eac3', bitRate: null }), 0, false, false],
    ['forced AAC', tracks, 0, false, true],
    ['no tracks', [], 0, false, false],
    ['development log level', tracks, 0, true, false]
  ]
  test.each(cases)('%s', async (_label, list, startTime, isDev, forceAAC) => {
    process.env.NODE_ENV = isDev ? 'development' : 'production'
    const stream = legacyStream(list, startTime, { forceAAC })
    await stream.generatePlaylist()
    const [recorded] = await recordLegacyFfmpeg(() => stream.start())
    await Bun.sleep(1) // the recorded command's 'end', which legacy logs
    const adjustedStartTime = Math.max(startTime - 30, 0)
    const first = list[0] ?? null
    const args = streamArgs({
      concatFilePath: join(dir, id, 'files.txt'),
      adjustedStartTime,
      trackStartTime: concatFileContent(list, adjustedStartTime).firstTrackStartTime,
      isDev,
      audioCodec: streamAudioCodec(forceAAC, first?.mimeType ?? null, first?.codec ?? null),
      firstTrack: first,
      segmentStartNumber: stream.segmentStartNumber,
      streamPath: join(dir, id),
      finalPlaylistPath: join(dir, id, 'final-output.m3u8')
    })
    expect(args).toEqual(recorded!)
    if (startTime > 30) expect(args.slice(0, 11)).toEqual(['-seek_timestamp', '1', '-f', 'concat', '-safe', '0', '-ss', '5s', '-noaccurate_seek', '-i', join(dir, id, 'files.txt')])
  })
})
