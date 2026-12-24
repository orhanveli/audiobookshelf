import { http, HttpResponse } from 'msw/http'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { LibraryItem } from '@/api/types/library-item'
import type { PlaySession } from '@/api/types/player'
import { loadChromecast } from '@/lib/chromecast'
import { usePlayerStore } from '@/stores/player'
import { apiPath, server } from '@/test/msw'
import PlayerHandler, { type PlayerHandlerHost } from './PlayerHandler'
import { installFakeCast } from '@/test/fake-cast'
import { installFakeMedia } from '@/test/fake-media'

const item = { id: 'li1', mediaType: 'book', updatedAt: 1, media: { coverPath: '/c.jpg', metadata: { title: 'Book', authors: [], narrators: [] } } } as unknown as LibraryItem

function makeSession(overrides: Partial<PlaySession> = {}): PlaySession {
  return {
    id: 'sess1',
    currentTime: 0,
    playMethod: 0,
    displayTitle: 'Book',
    displayAuthor: 'Author',
    audioTracks: [{ index: 1, startOffset: 0, duration: 1000, title: 't1', contentUrl: '/api/items/li1/file/1', mimeType: 'audio/mpeg' }],
    ...overrides
  } as PlaySession
}

interface Call {
  path: string
  body: unknown
}

let media: ReturnType<typeof installFakeMedia>
let calls: Call[]
let syncStatus: number
let host: { [K in keyof PlayerHandlerHost]: Mock<PlayerHandlerHost[K]> }
let session: PlaySession

function useServer(initial: PlaySession = makeSession()) {
  session = initial
  server.use(
    http.post(apiPath('/api/items/:id/play'), async ({ request }) => {
      calls.push({ path: new URL(request.url).pathname, body: await request.json() })
      return HttpResponse.json(session)
    }),
    http.post(apiPath('/api/items/:id/play/:episodeId'), async ({ request }) => {
      calls.push({ path: new URL(request.url).pathname, body: await request.json() })
      return HttpResponse.json(session)
    }),
    http.post(apiPath('/api/session/:id/:action'), async ({ request }) => {
      const text = await request.text()
      calls.push({ path: new URL(request.url).pathname, body: text ? JSON.parse(text) : undefined })
      return syncStatus === 200 ? HttpResponse.json({}) : new HttpResponse('nope', { status: syncStatus })
    })
  )
}

const callsTo = (suffix: string) => calls.filter((c) => c.path.endsWith(suffix))

beforeEach(() => {
  media = installFakeMedia()
  calls = []
  syncStatus = 200
  host = { setCurrentTime: vi.fn(), setDuration: vi.fn(), setBufferTime: vi.fn(), setPlaying: vi.fn(), setLoading: vi.fn(), setMediaSession: vi.fn(), mediaFinished: vi.fn(), showFailedProgressSyncs: vi.fn() }
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
})
afterEach(() => vi.useRealTimers())

/** Loads `item` and waits for the session to be applied to the audio element. */
async function start(playWhenReady = true, session?: PlaySession) {
  useServer(session)
  const handler = new PlayerHandler(host)
  handler.load(item, null, playWhenReady, 1)
  await vi.waitFor(() => expect(media.audio().getAttribute('src')).toBeTruthy())
  media.fire('loadedmetadata')
  return handler
}

/** One-second ticks; the media position moves by `step` before each. */
async function play(seconds: number, step = 1) {
  for (let i = 0; i < seconds; i++) {
    media.audio().currentTime += step
    await vi.advanceTimersByTimeAsync(1000)
  }
}

describe('PlayerHandler', () => {
  it('posts the legacy play body with the stored device id', async () => {
    localStorage.setItem('absDeviceId', 'dev-1')
    await start()
    expect(calls[0]).toEqual({
      path: apiPath('/api/items/li1/play'),
      body: { deviceInfo: { clientName: 'Abs Web', deviceId: 'dev-1' }, supportedMimeTypes: ['audio/flac', 'audio/mpeg', 'audio/mp4'], mediaPlayer: 'html5', forceTranscode: false, forceDirectPlay: false }
    })
    expect(usePlayerStore.getState().playbackSessionId).toBe('sess1')
    expect(host.setMediaSession).toHaveBeenCalled()
  })

  it('creates and stores a device id when none is stored', async () => {
    await start()
    const deviceId = (calls[0].body as { deviceInfo: { deviceId: string } }).deviceInfo.deviceId
    expect(deviceId).toMatch(/^[\w-]{21}$/)
    expect(localStorage.getItem('absDeviceId')).toBe(deviceId)
  })

  it('posts to the episode play path for an episode', async () => {
    useServer()
    new PlayerHandler(host).load(item, 'ep1', true, 1)
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].path).toBe(apiPath('/api/items/li1/play/ep1'))
  })

  it('syncs after 20 s listened, then every 10 s', async () => {
    await start()
    expect(media.play).toHaveBeenCalled()
    await play(19)
    expect(callsTo('/sync')).toHaveLength(0)
    await play(1)
    await vi.waitFor(() => expect(callsTo('/sync')).toHaveLength(1))
    expect(callsTo('/sync')[0]).toEqual({ path: apiPath('/api/session/sess1/sync'), body: { timeListened: 20, currentTime: 20 } })
    await play(9)
    expect(callsTo('/sync')).toHaveLength(1)
    await play(1)
    await vi.waitFor(() => expect(callsTo('/sync')).toHaveLength(2))
    expect(callsTo('/sync')[1].body).toEqual({ timeListened: 10, currentTime: 30 })
  })

  it('skips the sync when the position moved less than 1 s, and closes with the unsynced time', async () => {
    const handler = await start()
    await play(25, 0)
    expect(callsTo('/sync')).toHaveLength(0)
    handler.closePlayer()
    await vi.waitFor(() => expect(callsTo('/close')).toHaveLength(1))
    expect(callsTo('/close')[0]).toEqual({ path: apiPath('/api/session/sess1/close'), body: { timeListened: 25, currentTime: 0 } })
    expect(usePlayerStore.getState().playbackSessionId).toBeNull()
  })

  it('aborts a sync after 9 s and a close after 6 s (legacy axios timeouts)', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    const handler = await start()
    await play(20)
    await vi.waitFor(() => expect(callsTo('/sync')).toHaveLength(1))
    expect(timeout.mock.calls).toEqual([[9000]])
    handler.closePlayer()
    await vi.waitFor(() => expect(callsTo('/close')).toHaveLength(1))
    expect(timeout.mock.calls).toEqual([[9000], [6000]])
  })

  it('closes without a body when 20 s or less were listened since the last sync', async () => {
    const handler = await start()
    await play(20, 0)
    handler.closePlayer()
    await vi.waitFor(() => expect(callsTo('/close')).toHaveLength(1))
    expect(callsTo('/close')[0].body).toBeUndefined()
  })

  it('syncs a seek while paused, but not a seek without sync', async () => {
    const handler = await start(false)
    handler.seek(50)
    await vi.waitFor(() => expect(callsTo('/sync')).toHaveLength(1))
    expect(callsTo('/sync')[0].body).toEqual({ timeListened: 0, currentTime: 50 })
    expect(host.setCurrentTime).toHaveBeenLastCalledWith(50)
    handler.seek(80, false)
    expect(media.audio().currentTime).toBe(80)
    expect(callsTo('/sync')).toHaveLength(1)
  })

  it('shows the failed-sync toast once after 4 failed syncs, then counts again', async () => {
    syncStatus = 500
    const handler = await start(false)
    for (const t of [10, 20, 30]) handler.seek(t)
    await vi.waitFor(() => expect(callsTo('/sync')).toHaveLength(3))
    await Promise.resolve()
    expect(host.showFailedProgressSyncs).not.toHaveBeenCalled()
    handler.seek(40)
    await vi.waitFor(() => expect(host.showFailedProgressSyncs).toHaveBeenCalledTimes(1))
    for (const t of [50, 60, 70]) handler.seek(t)
    await vi.waitFor(() => expect(callsTo('/sync')).toHaveLength(7))
    await new Promise((r) => setTimeout(r, 0))
    expect(host.showFailedProgressSyncs).toHaveBeenCalledTimes(1)
  })

  it('re-requests the session with forceTranscode after an audio error', async () => {
    await start()
    media.fire('error')
    await vi.waitFor(() => expect(calls.filter((c) => c.path.endsWith('/play'))).toHaveLength(2))
    expect(calls[calls.length - 1].body).toMatchObject({ forceTranscode: true, mediaPlayer: 'html5' })
  })

  it('applies the playback rate on every PLAYING state and reports state to the host', async () => {
    const handler = await start(false)
    handler.setPlaybackRate(1.7)
    expect(media.audio().playbackRate).toBe(1.7)
    media.audio().playbackRate = 1
    handler.play()
    expect(media.audio().playbackRate).toBe(1.7)
    expect(host.setPlaying).toHaveBeenLastCalledWith(true)
    expect(host.setDuration).toHaveBeenLastCalledWith(1000)
    handler.pause()
    expect(host.setPlaying).toHaveBeenLastCalledWith(false)
  })

  it('jumps by the user-settings amounts, clamped to 0 and the duration', async () => {
    const handler = await start(false)
    handler.seek(995, false)
    handler.jumpForward()
    expect(media.audio().currentTime).toBe(1000)
    handler.seek(5, false)
    handler.jumpBackward()
    expect(media.audio().currentTime).toBe(0)
    // A jump is a seek, so a paused jump syncs.
    await vi.waitFor(() =>
      expect(
        callsTo('/sync')
          .map((c) => (c.body as { currentTime: number }).currentTime)
          .sort()
      ).toEqual([0, 1000])
    )
  })

  it('reports finished with the item and syncs the end position', async () => {
    const handler = await start()
    media.audio().currentTime = 1000
    media.fire('ended')
    expect(host.mediaFinished).toHaveBeenCalledWith('li1', null)
    await vi.waitFor(() => expect(callsTo('/sync')).toHaveLength(1))
    expect(callsTo('/sync')[0].body).toEqual({ timeListened: 0, currentTime: 1000 })
    expect(handler.playInterval).toBeNull()
  })

  it('switches local to cast and back, re-preparing at the current time', async () => {
    const cast = installFakeCast()
    loadChromecast()
    window.__onGCastApiAvailable!(true)
    const handler = await start(false)
    handler.seek(120)
    // The server opens the next session at the synced position.
    session = makeSession({ id: 'sess2', currentTime: 120 })

    usePlayerStore.setState({ isCasting: true })
    handler.switchPlayer()
    await vi.waitFor(() => expect(cast.session.loadMedia).toHaveBeenCalledTimes(1))
    expect(calls.filter((c) => c.path.endsWith('/play'))[1].body).toMatchObject({ mediaPlayer: 'chromecast', forceDirectPlay: true, supportedMimeTypes: [] })
    expect(cast.session.loadMedia.mock.calls[0][0]).toMatchObject({ currentTime: 120, autoplay: false })
    expect(document.getElementById('audio-player')).toBeNull()

    usePlayerStore.setState({ isCasting: false })
    handler.switchPlayer()
    expect(cast.controller.stop).toHaveBeenCalled()
    await vi.waitFor(() => expect(calls.filter((c) => c.path.endsWith('/play'))).toHaveLength(3))
    expect(calls.at(-1)!.body).toMatchObject({ mediaPlayer: 'html5', forceDirectPlay: false })
    cast.uninstall()
  })

  describe('a session answer that arrives late', () => {
    /** Answers `POST /play` for each item only when told to. */
    function holdAnswers() {
      const answers = new Map<string, () => void>()
      useServer()
      server.use(
        http.post(apiPath('/api/items/:id/play'), async ({ params }) => {
          const id = params.id as string
          await new Promise<void>((resolve) => answers.set(id, resolve))
          return HttpResponse.json(makeSession({ id: `sess-${id}`, displayTitle: id }))
        })
      )
      return async (id: string) => {
        await vi.waitFor(() => expect(answers.has(id)).toBe(true))
        return answers.get(id)!
      }
    }

    it.each([
      ['closed on the server', 'token1', 1],
      ['left alone after a logout or an expired login', null, 0]
    ])('after the close: not played, %s', async (_name, token, closes) => {
      const answerOf = holdAnswers()
      const handler = new PlayerHandler(host)
      handler.load(item, null, true, 1)
      const answer = await answerOf('li1')
      handler.resetPlayer()
      if (token) localStorage.setItem('token', token)
      answer()
      await new Promise((r) => setTimeout(r, 30))
      expect(callsTo('/close').map((c) => c.path)).toEqual(Array(closes).fill(apiPath('/api/session/sess-li1/close')))
      expect(handler.currentSessionId).toBeNull()
      expect(document.getElementById('audio-player')).toBeNull()
      expect(host.setMediaSession).not.toHaveBeenCalled()
    })

    it('after another item was loaded: only the session of that item is used', async () => {
      localStorage.setItem('token', 'token1')
      const answerOf = holdAnswers()
      const handler = new PlayerHandler(host)
      handler.load(item, null, true, 1)
      const first = await answerOf('li1')
      handler.load({ ...item, id: 'li2' }, null, true, 1)
      const second = await answerOf('li2')
      first()
      await new Promise((r) => setTimeout(r, 30))
      expect(handler.currentSessionId).toBeNull()
      expect(media.audio().getAttribute('src')).toBeNull()
      second()
      await vi.waitFor(() => expect(handler.currentSessionId).toBe('sess-li2'))
      expect(handler.displayTitle).toBe('li2')
      // The server closed the first when the same device opened the second.
      expect(callsTo('/close')).toEqual([])
    })
  })

  it('resets the HLS stream only for the current session', async () => {
    const handler = await start(false, makeSession({ playMethod: 2, audioTracks: [{ index: 0, startOffset: 0, duration: 1000, title: 't', contentUrl: '/hls/sess1/output.m3u8', mimeType: 'application/vnd.apple.mpegurl' }] }))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const reset = vi.spyOn(handler.player as unknown as { resetStream: (t: number) => Promise<void> }, 'resetStream').mockResolvedValue()
    handler.resetStream(30, 'other')
    expect(reset).not.toHaveBeenCalled()
    handler.resetStream(30, 'sess1')
    expect(reset).toHaveBeenCalledWith(30)
  })
})
