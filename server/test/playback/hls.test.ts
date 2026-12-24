import { describe, expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { OpenPlaybackSession, StreamHandle } from '../../src/ports'
import { BASE, makeApp, useTempDir } from '../auth/helpers'
import { recordingPorts } from '../helpers/recording-ports'

useTempDir()

/** A fake live transcode (legacy `Stream`): records the segment numbers it is asked about and answers `resetAt`. */
function fakeStream(id: string, opts: { isResetting?: boolean; resetAt?: number | null } = {}) {
  const asked: number[] = []
  const stream: StreamHandle = {
    id,
    isResetting: opts.isResetting ?? false,
    clientPlaylistUri: `/hls/${id}/output.m3u8`,
    checkSegmentNumberRequest: async (n) => (asked.push(n), opts.resetAt ?? null)
  }
  return { stream, asked }
}

async function setup(streamOpts?: Parameters<typeof fakeStream>[1]) {
  const { ports, calls } = recordingPorts()
  const { app, deps } = await makeApp({ ports })
  const id = crypto.randomUUID()
  const { stream, asked } = fakeStream(id, streamOpts)
  // An open transcode session holding the stream, as `startSession` leaves it once the port has opened one.
  deps.areas.playback.playbackSessions.sessions.push({ id, userId: 'listener', stream, displayTitle: 'Book Solo' } as OpenPlaybackSession)
  const streamDir = join(deps.config.metadataPath, 'streams', id)
  mkdirSync(streamDir, { recursive: true })
  writeFileSync(join(streamDir, 'output.m3u8'), '#EXTM3U\n')
  writeFileSync(join(streamDir, 'output-0.ts'), 'segment-bytes')
  // A real playlist outside this stream's dir: a traversal to it must be refused, not served.
  mkdirSync(join(deps.config.metadataPath, 'streams', 'other'), { recursive: true })
  writeFileSync(join(deps.config.metadataPath, 'streams', 'other', 'output.m3u8'), '#EXTM3U other\n')
  const get = (file: string) => app.request(`${BASE}/hls/${id}/${file}`)
  const resets = () => calls.filter((c) => c.port === 'realtime' && c.args.includes('stream_reset')).map((c) => [c.method, ...c.args])
  return { get, asked, resets, id, streamDir }
}

describe('GET /hls/:stream/:file (legacy HlsRouter.streamFileRequest)', () => {
  test('a stream that is not open is 404, before any file check', async () => {
    const { app } = await makeApp({ ports: recordingPorts().ports })
    const res = await app.request(`${BASE}/hls/${crypto.randomUUID()}/..%2F..%2Fx.mp3`)
    expect([res.status, await res.text()]).toEqual([404, 'Not Found'])
  })

  test('a path outside the stream dir is 400 (validateStreamFilePath), even to an existing .m3u8/.ts file', async () => {
    const { get } = await setup()
    // Both pass the extension check and name a file that exists, so only the path check refuses them.
    for (const file of ['..%2Fother%2Foutput.m3u8', '..%2F..%2Fstreams%2Fother%2Foutput.m3u8']) {
      const res = await get(file)
      expect([file, res.status, await res.text()]).toEqual([file, 400, 'Bad Request'])
    }
  })

  // Deviations row: Bun parses request URLs with WHATWG rules, which resolve dot segments (`.`, `..`, `%2E`, `%2E%2E`) and
  // treat `\` as `/` before routing; Node hands legacy the raw path. Legacy's answers are in the comments.
  test('dot segments and backslashes are resolved before routing', async () => {
    const { get } = await setup()
    const page = (text: string) => text.startsWith('<!DOCTYPE html>') && text.includes('Cannot GET')
    for (const file of ['.', '%2E', '..', '%2E%2E', '..\\..\\x']) {
      // Legacy: 400 (`relative()` is '' or starts with '..'). Here: the path loses the segment, no route matches, Express 404 page.
      const res = await get(file)
      expect([file, res.status, page(await res.text())]).toEqual([file, 404, true])
    }
    // Legacy: three segments, no route, 404 page. Here: `/hls/<id>/output.m3u8`, the same stream's own playlist.
    const res = await get('x/../output.m3u8')
    expect([res.status, await res.text()]).toEqual([200, '#EXTM3U\n'])
  })

  test('an extension other than .ts or .m3u8 is 400', async () => {
    const { get } = await setup()
    for (const file of ['notes.txt', 'output.mp3', 'output']) expect([file, (await get(file)).status]).toEqual([file, 400])
  })

  test('an existing playlist and segment are sent with send headers', async () => {
    const { get } = await setup()
    const playlist = await get('output.m3u8')
    expect([playlist.status, await playlist.text()]).toEqual([200, '#EXTM3U\n'])
    expect(playlist.headers.get('content-type')).toBe('application/vnd.apple.mpegurl')
    const segment = await get('output-0.ts')
    expect([segment.status, await segment.text(), segment.headers.get('accept-ranges')]).toEqual([200, 'segment-bytes', 'bytes'])
    expect(segment.headers.get('content-type')).toBe('video/mp2t')
    expect(segment.headers.get('last-modified')).not.toBeNull()
  })

  test("only the stream's playlist and segments are sent, not other files of its folder", async () => {
    const { get, asked, id, streamDir } = await setup({ resetAt: 42 })
    for (const file of ['final-output.m3u8', 'x-1.ts', 'output--1.ts', 'output-1e3.ts']) {
      writeFileSync(join(streamDir, file), id)
      expect([file, (await get(file)).status]).toEqual([file, 404])
    }
    expect(asked).toEqual([])
  })

  test("another session's stream cannot be reached through this one", async () => {
    const { get } = await setup()
    for (const file of ['..%2fother%2foutput.m3u8', '%2e%2e%2Fother%2Foutput.m3u8']) expect([file, (await get(file)).status]).toEqual([file, 400])
  })

  test('a missing segment asks the stream for its number and emits stream_reset to its listener when it answers a time', async () => {
    const { get, asked, resets, id } = await setup({ resetAt: 42 })
    const res = await get('output-12.ts')
    expect([res.status, await res.text()]).toEqual([404, 'Not Found'])
    expect(asked).toEqual([12])
    expect(resets()).toEqual([['clientEmitter', 'listener', 'stream_reset', { startTime: 42, streamId: id }]])
  })

  test('a missing segment with no reset time: 404, no event', async () => {
    const { get, asked, resets } = await setup({ resetAt: null })
    expect((await get('output-3.ts')).status).toBe(404)
    expect([asked, resets()]).toEqual([[3], []])
  })

  test('a missing segment while the stream is resetting does not ask it', async () => {
    const { get, asked, resets } = await setup({ isResetting: true, resetAt: 42 })
    expect((await get('output-5.ts')).status).toBe(404)
    expect([asked, resets()]).toEqual([[], []])
  })

  test('a missing playlist is 404 without asking the stream', async () => {
    const { get, asked } = await setup({ resetAt: 42 })
    expect((await get('other.m3u8')).status).toBe(404)
    expect(asked).toEqual([])
  })
})
