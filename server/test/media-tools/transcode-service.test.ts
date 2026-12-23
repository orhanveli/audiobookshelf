import { describe, expect, setDefaultTimeout, spyOn, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { logger } from '../../src/lib/logger'
import type { FfmpegResult, FfmpegRunner, FfmpegRunOptions } from '../../src/media/ffmpeg'
import { TranscodeService } from '../../src/media-tools/transcode-service'
import type { OpenPlaybackSession } from '../../src/ports'
import type { PortContext } from '../../src/ports/context'
import { newPlaybackSession } from '../../src/services/playback/sessions'
import { BASE, login, makeApp, post, useTempDir } from '../auth/helpers'
import { fixtureItemIds, loadFixtureItem } from '../helpers/fixture-items'
import { recordingPorts } from '../helpers/recording-ports'
import { until } from '../helpers/until'

setDefaultTimeout(30_000)

describe('TranscodeService', () => {
  useTempDir()

  async function setup() {
    const { deps, item } = await loadFixtureItem('book-solo')
    const { ports, calls } = recordingPorts()
    let live = 0
    const media = {
      ffmpeg: (_args: string[], opts: FfmpegRunOptions = {}) =>
        new Promise<FfmpegResult>((resolve) => {
          live++
          opts.onStart?.('ffmpeg')
          opts.signal?.addEventListener('abort', () => {
            live--
            resolve({ code: null, killed: true, signal: 'SIGKILL', stderrTail: [] })
          })
        })
    } as unknown as FfmpegRunner
    const ctx: PortContext = { ...deps, ports: () => ports, deps: () => ({ ...deps, media }) }
    const events = () => calls.filter((c) => c.port === 'realtime').map((c) => c.args[1])
    const newSession = () => newPlaybackSession(item, 'u1', 'html5', {} as never, 0)
    return { service: new TranscodeService(ctx), deps, item, newSession, events, live: () => live, streamsPath: join(deps.config.metadataPath, 'streams') }
  }

  test('openStream writes the playlist, starts the transcode and answers the handle; closing it clears the session', async () => {
    const { service, newSession, streamsPath, events, live } = await setup()
    const session = newSession()
    const stream = await service.openStream(session, 0)
    session.stream = stream
    expect(stream.clientPlaylistUri).toBe(`/hls/${session.id}/output.m3u8`)
    expect(readFileSync(join(streamsPath, session.id, 'output.m3u8'), 'utf8')).toStartWith('#EXTM3U')
    expect(service.getStream(session.id)).toBe(stream)
    await until(() => live() === 1)

    const debug = spyOn(logger, 'debug')
    await service.closeStream('unknown')
    await service.closeStream(session.id)
    expect(debug.mock.calls.flat()).toContain(`[PlaybackSessionManager] Stream closed for session "${session.id}" (Device: null null / null)`)
    debug.mockRestore()
    expect([service.getStream(session.id), session.stream, live(), existsSync(join(streamsPath, session.id))]).toEqual([null, null, 0, false])
    expect(events()).toEqual(['stream_progress', 'stream_closed'])
  })

  test('openStream rejects, and leaves nothing behind, when the item is gone or the playlist cannot be written', async () => {
    const { service, newSession, streamsPath, events } = await setup()
    await expect(service.openStream({ ...newSession(), libraryItemId: crypto.randomUUID() }, 0)).rejects.toThrow('not found')
    const session = newSession()
    mkdirSync(join(streamsPath, session.id, 'output.m3u8'), { recursive: true }) // a folder in the playlist's place
    await expect(service.openStream(session, 0)).rejects.toThrow()
    expect([service.getStream(session.id), events(), readdirSync(streamsPath)]).toEqual([null, [], []])
  })

  test('stop ends every open stream without events and keeps their folders; no stream opens afterwards', async () => {
    const { service, newSession, streamsPath, events, live } = await setup()
    const sessions = [newSession(), newSession()]
    for (const session of sessions) await service.openStream(session, 0)
    await until(() => live() === 2)
    const opening = service.openStream(newSession(), 0).catch((error: Error) => error)
    await service.stop()
    await opening
    await expect(service.openStream(newSession(), 0)).rejects.toThrow()
    expect(live()).toBe(0)
    expect(events()).toEqual(['stream_progress', 'stream_progress'])
    for (const { id } of sessions) expect([service.getStream(id), existsSync(join(streamsPath, id))]).toEqual([null, true])
  })

  describe('removeOrphanStreams', () => {
    test('removes only uuid v4 folders without an open session, and never follows a link', async () => {
      const { service, deps, newSession, streamsPath } = await setup()
      const open = newSession()
      deps.areas.playback.playbackSessions.sessions.push(open as OpenPlaybackSession)
      const [orphan, file, link] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()]
      const v1 = '11111111-1111-1111-8111-111111111111'
      const kept = [open.id, v1, `x-${crypto.randomUUID()}`, 'notes']
      const outside = mkdtempSync(join(dirname(deps.config.metadataPath), 'outside-'))
      writeFileSync(join(outside, 'book.mp3'), 'audio')
      for (const name of [orphan, ...kept]) mkdirSync(join(streamsPath, name), { recursive: true })
      writeFileSync(join(streamsPath, orphan, 'output-0.ts'), '')
      symlinkSync(outside, join(streamsPath, orphan, 'link'))
      writeFileSync(join(streamsPath, file), '')
      symlinkSync(outside, join(streamsPath, link))

      await service.removeOrphanStreams()
      expect(readdirSync(streamsPath).sort()).toEqual([...kept, file, link].sort())
      expect(readdirSync(outside)).toEqual(['book.mp3'])
    })

    test('creates the streams folder', async () => {
      const { service, streamsPath } = await setup()
      await service.removeOrphanStreams()
      expect(existsSync(streamsPath)).toBe(true)
    })

    test("rejects with legacy's text when the folder cannot be made", async () => {
      const { service, streamsPath } = await setup()
      mkdirSync(dirname(streamsPath), { recursive: true })
      writeFileSync(streamsPath, 'a file')
      await expect(service.removeOrphanStreams()).rejects.toThrow(`[PlaybackSessionManager] Failed to create streams directory at "${streamsPath}"`)
    })
  })

  test('the whole path over HTTP: play, playlist, and the old Android track request redirected with the body Express sends', async () => {
    const { ports } = recordingPorts()
    const { app, deps } = await makeApp({ ports })
    const service = new TranscodeService({ ...deps, ports: () => ports, deps: () => deps })
    ports.transcode = service
    const token = ((await (await login(app, 'user', { 'x-return-tokens': 'true' })).json()) as { user: { accessToken: string } }).user.accessToken
    const session = (await (await post(app, `/api/items/${fixtureItemIds().solo}/play`, { deviceInfo: { deviceId: 'd' } }, { authorization: `Bearer ${token}` })).json()) as { id: string; audioTracks: Array<{ contentUrl: string }> }
    const url = `/hls/${session.id}/output.m3u8`
    expect(session.audioTracks[0]!.contentUrl).toBe(url)
    expect((await app.request(BASE + url)).status).toBe(200)

    const track = `${BASE}/public/session/${session.id}/track/1`
    const text = await app.request(track)
    expect([text.status, text.headers.get('location'), await text.text()]).toEqual([302, url, `Found. Redirecting to ${url}`])
    const html = await app.request(track, { headers: { accept: 'text/html' } })
    expect(await html.text()).toBe(`<p>Found. Redirecting to <a href="${url}">${url}</a></p>`)
    await service.stop()
  })
})
