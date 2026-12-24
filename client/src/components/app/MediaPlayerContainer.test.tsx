import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LibraryItem } from '@/api/types/library-item'
import type { PlaySession } from '@/api/types/player'
import { bus } from '@/lib/bus'
import { useHotkeys } from '@/lib/hotkeys'
import { toast } from '@/lib/toast'
import { installFakeMedia } from '@/test/fake-media'
import { usePlayerStore, type QueueItem } from '@/stores/player'
import { makeUser, signIn, useAppHandlers } from '@/test/app'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { MediaPlayerContainer } from './MediaPlayerContainer'

function makeItem(id: string, chapters: { id: number; start: number; end: number; title: string }[] = []): LibraryItem {
  return {
    id,
    libraryId: 'lib1',
    mediaType: 'book',
    updatedAt: 7,
    media: { coverPath: '/c.jpg', chapters, metadata: { title: `Title ${id}`, authors: [{ id: 'a1', name: 'Author One' }], narrators: [], authorName: 'Author One', seriesName: 'Series A' } }
  } as unknown as LibraryItem
}

const session = (id: string, duration = 1000): PlaySession => ({ id: `sess-${id}`, currentTime: 0, playMethod: 0, displayTitle: `Title ${id}`, displayAuthor: 'Author One', audioTracks: [{ index: 1, startOffset: 0, duration, title: 't', contentUrl: '/x', mimeType: 'audio/mpeg' }] }) as PlaySession

let media: ReturnType<typeof installFakeMedia>
let requests: string[]
let answer: { promise: Promise<void>; resolve: () => void }
const items = new Map<string, LibraryItem>()

function Harness() {
  useHotkeys()
  return (
    <>
      <MediaPlayerContainer />
      <span data-testid="harness" />
    </>
  )
}

beforeEach(() => {
  media = installFakeMedia()
  requests = []
  items.clear()
  items.set(
    'li1',
    makeItem('li1', [
      { id: 0, start: 0, end: 60, title: 'Ch 1' },
      { id: 1, start: 60, end: 1000, title: 'Ch 2' }
    ])
  )
  items.set('li2', makeItem('li2'))
  vi.spyOn(console, 'log').mockImplementation(() => {})
  signIn(makeUser('user'))
  useAppHandlers()
  server.use(
    http.get(apiPath('/api/items/:id'), ({ params, request }) => {
      const url = new URL(request.url)
      requests.push(`GET ${url.pathname}${url.search}`)
      return HttpResponse.json(items.get(params.id as string))
    }),
    http.post(apiPath('/api/items/:id/play'), ({ params }) => {
      requests.push(`POST ${apiPath(`/api/items/${params.id}/play`)}`)
      return HttpResponse.json(session(params.id as string))
    }),
    http.post(apiPath('/api/session/:id/:action'), ({ params }) => {
      requests.push(`POST ${apiPath(`/api/session/${params.id}/${params.action}`)}`)
      return HttpResponse.json({})
    })
  )
})
afterEach(() => vi.useRealTimers())

/** Plays `id` through the bus and waits until the audio element has loaded its track. */
async function playItem(id: string, queueItems?: QueueItem[]) {
  // The test router renders the element after its first load.
  await screen.findByTestId('harness')
  act(() => bus.emit('play-item', { libraryItemId: id, queueItems }))
  await screen.findByRole('link', { name: `Title ${id}` })
  await waitFor(() => expect(media.audio()?.getAttribute('src')).toBeTruthy())
  act(() => media.fire('loadedmetadata'))
}

const queueItem = (id: string): QueueItem => ({ libraryItemId: id, libraryId: 'lib1', episodeId: null, title: `Title ${id}`, subtitle: '', caption: '', duration: 100, coverPath: null })
const key = (keyCode: number, shiftKey = false) => act(() => void fireEvent.keyDown(window, { keyCode, shiftKey }))

describe('MediaPlayerContainer', () => {
  it('renders nothing until an item plays', () => {
    const { container } = renderWithProviders(<Harness />)
    expect(container.querySelector('#mediaPlayerContainer')).toBeNull()
  })

  it("bus 'play-item' fetches the expanded item, then opens the session and plays", async () => {
    renderWithProviders(<Harness />)
    await playItem('li1')
    expect(requests.slice(0, 2)).toEqual([`GET ${apiPath('/api/items/li1')}?expanded=1`, `POST ${apiPath('/api/items/li1/play')}`])
    expect(usePlayerStore.getState().streamLibraryItem?.id).toBe('li1')
    expect(media.play).toHaveBeenCalled()
    expect(await screen.findByRole('button', { name: 'Pause' })).toBeInTheDocument()
    expect(screen.getByText('Author One')).toBeInTheDocument()
  })

  it('a second play-item for the playing item seeks to startTime instead of reloading', async () => {
    renderWithProviders(<Harness />)
    await playItem('li1')
    act(() => bus.emit('play-item', { libraryItemId: 'li1', startTime: 120 }))
    expect(media.audio().currentTime).toBe(120)
    expect(requests.filter((r) => r.startsWith('GET'))).toHaveLength(1)
  })

  it('plays the next queue item when the media finishes with auto-play on', async () => {
    renderWithProviders(<Harness />)
    await playItem('li1', [queueItem('li1'), queueItem('li2')])
    act(() => media.fire('ended'))
    await screen.findByRole('link', { name: 'Title li2' })
    expect(requests).toContain(`GET ${apiPath('/api/items/li2')}?expanded=1`)
    expect(usePlayerStore.getState().queueItems.map((q) => q.libraryItemId)).toEqual(['li1', 'li2'])
  })

  it('does not advance the queue with auto-play off', async () => {
    usePlayerStore.getState().setQueueAutoPlay(false)
    renderWithProviders(<Harness />)
    await playItem('li1', [queueItem('li1'), queueItem('li2')])
    act(() => media.fire('ended'))
    await new Promise((r) => setTimeout(r, 20))
    expect(requests).not.toContain(`GET ${apiPath('/api/items/li2')}?expanded=1`)
  })

  it('the sleep timer countdown pauses at 0 and toasts', async () => {
    const info = vi.spyOn(toast, 'info')
    const { user } = renderWithProviders(<Harness />)
    await playItem('li1')
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    await user.click(screen.getByRole('button', { name: 'Sleep timer' }))
    await user.click(await screen.findByText('5 minutes'))
    expect(screen.getByRole('button', { name: 'Sleep timer' })).toHaveTextContent('5m')
    media.pause.mockClear()
    await act(() => vi.advanceTimersByTimeAsync(299_000))
    expect(media.pause).not.toHaveBeenCalled()
    await act(() => vi.advanceTimersByTimeAsync(1000))
    expect(media.pause).toHaveBeenCalledTimes(1)
    expect(info).toHaveBeenCalledWith('Sleep timer done... zZzzZz')
    expect(screen.getByRole('button', { name: 'Sleep timer' })).toHaveTextContent('snooze')
  })

  it('the end-of-chapter timer pauses when the chapter changes', async () => {
    const info = vi.spyOn(toast, 'info')
    // Before playing: the player's 1 s tick reports the position.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    const { user } = renderWithProviders(<Harness />)
    await playItem('li1')
    await user.click(screen.getByRole('button', { name: 'Sleep timer' }))
    await user.click(await screen.findByText('End of Chapter'))
    expect(screen.getByRole('button', { name: 'Sleep timer' })).toHaveTextContent('EoC')
    media.pause.mockClear()
    media.audio().currentTime = 50
    await act(() => vi.advanceTimersByTimeAsync(1000))
    expect(media.pause).not.toHaveBeenCalled()
    media.audio().currentTime = 61
    await act(() => vi.advanceTimersByTimeAsync(1000))
    expect(media.pause).toHaveBeenCalledTimes(1)
    expect(info).toHaveBeenCalledWith('Sleep timer done... zZzzZz')
  })

  it('handles the player hotkeys', async () => {
    renderWithProviders(<Harness />)
    await playItem('li1')
    const audio = media.audio()

    key(32) // Space
    expect(audio.paused).toBe(true)
    key(32)
    expect(audio.paused).toBe(false)

    audio.currentTime = 100
    key(39) // ArrowRight
    expect(audio.currentTime).toBe(110)
    key(37) // ArrowLeft
    expect(audio.currentTime).toBe(100)

    key(40) // ArrowDown
    expect(audio.volume).toBeCloseTo(0.9)
    key(38) // ArrowUp
    expect(audio.volume).toBeCloseTo(1)
    key(77) // KeyM
    expect(audio.volume).toBe(0)
    key(77)
    expect(audio.volume).toBeCloseTo(1)

    key(38, true) // Shift-ArrowUp
    expect(audio.playbackRate).toBeCloseTo(1.1)
    key(40, true) // Shift-ArrowDown
    expect(audio.playbackRate).toBeCloseTo(1)

    key(76) // KeyL
    await waitFor(() => expect(document.getElementById('chapter-row-1')).not.toBeNull())
    key(76)
    await waitFor(() => expect(document.getElementById('chapter-row-1')).toBeNull())

    key(27) // Escape
    await waitFor(() => expect(usePlayerStore.getState().streamLibraryItem).toBeNull())
    await waitFor(() => expect(requests).toContain(`POST ${apiPath('/api/session/sess-li1/close')}`))
  })

  it("closes the player without a server call on 'user-session-closed' for its session only", async () => {
    renderWithProviders(<Harness />)
    await playItem('li1')
    act(() => bus.emit('user-session-closed', 'other'))
    expect(usePlayerStore.getState().streamLibraryItem?.id).toBe('li1')
    act(() => bus.emit('user-session-closed', 'sess-li1'))
    expect(usePlayerStore.getState().streamLibraryItem).toBeNull()
    expect(usePlayerStore.getState().playbackSessionId).toBeNull()
    expect(document.getElementById('audio-player')).toBeNull()
    await new Promise((r) => setTimeout(r, 20))
    expect(requests.some((r) => r.endsWith('/close'))).toBe(false)
  })

  it("seeks without syncing on 'playback-time-update'", async () => {
    renderWithProviders(<Harness />)
    await playItem('li1')
    act(() => media.audio().pause())
    act(() => bus.emit('playback-time-update', 300))
    expect(media.audio().currentTime).toBe(300)
    await new Promise((r) => setTimeout(r, 20))
    expect(requests.some((r) => r.endsWith('/sync'))).toBe(false)
  })

  it('sets the media session metadata and handlers', async () => {
    const handlers: Record<string, ((d: { seekTime?: number }) => void) | null> = {}
    const mediaSession = { metadata: null as unknown, playbackState: 'none', setActionHandler: (name: string, fn: (d: { seekTime?: number }) => void) => (handlers[name] = fn) }
    Object.defineProperty(navigator, 'mediaSession', { value: mediaSession, configurable: true })
    vi.stubGlobal(
      'MediaMetadata',
      class {
        constructor(init: object) {
          Object.assign(this, init)
        }
      }
    )
    renderWithProviders(<Harness />)
    await playItem('li1')
    expect(mediaSession.metadata).toEqual({
      title: 'Title li1',
      artist: 'Author One',
      album: 'Series A',
      artwork: [{ src: apiPath('/api/items/li1/cover?ts=7&raw=1') }],
      chapterInfo: [
        { title: 'Ch 1', startTime: 0 },
        { title: 'Ch 2', startTime: 60 }
      ]
    })
    expect(Object.keys(handlers).sort()).toEqual(['nexttrack', 'pause', 'play', 'previoustrack', 'seekbackward', 'seekforward', 'seekto', 'stop'])
    await waitFor(() => expect(mediaSession.playbackState).toBe('playing'))
    act(() => handlers.seekto!({ seekTime: 200 }))
    expect(media.audio().currentTime).toBe(200)
    act(() => handlers.nexttrack!({}))
    expect(media.audio().currentTime).toBe(210)
    act(() => handlers.pause!({}))
    expect(mediaSession.playbackState).toBe('paused')
    vi.unstubAllGlobals()
    Reflect.deleteProperty(navigator, 'mediaSession')
  })

  describe('unmounted while playing', () => {
    async function unmountPlaying(beforeUnmount: () => void = () => {}) {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
      const { unmount } = renderWithProviders(
        <StrictMode>
          <Harness />
        </StrictMode>
      )
      await playItem('li1')
      const audio = media.audio()
      expect(audio.paused).toBe(false)
      await act(() => vi.advanceTimersByTimeAsync(5000))
      beforeUnmount()
      requests = []
      unmount()
      const position = vi.spyOn(HTMLMediaElement.prototype, 'currentTime', 'get').mockClear() // the fake's spy
      await vi.advanceTimersByTimeAsync(60_000)
      expect(position).not.toHaveBeenCalled()
      expect(audio.paused).toBe(true)
      expect(document.getElementById('audio-player')).toBeNull()
      expect(usePlayerStore.getState()).toMatchObject({ streamLibraryItem: null, playbackSessionId: null, isPlaying: false })
    }

    it('signed in (the error screen): stops, and closes the session once', async () => {
      await unmountPlaying()
      await vi.waitFor(() => expect(requests).toEqual([`POST ${apiPath('/api/session/sess-li1/close')}`]))
    })

    it('logged out or expired: stops without a request', async () => {
      await unmountPlaying(() => localStorage.removeItem('token'))
      expect(requests).toEqual([])
    })

    it.each([
      ['item', http.get(apiPath('/api/items/:id'), async () => (await answer.promise, HttpResponse.json(items.get('li1'))))],
      ['session', http.post(apiPath('/api/items/:id/play'), async () => (await answer.promise, HttpResponse.json(session('li1'))))]
    ])('the %s that arrives later starts nothing', async (_name, handler) => {
      let resolve = () => {}
      answer = { promise: new Promise<void>((r) => (resolve = r)), resolve: () => resolve() }
      const error = vi.spyOn(console, 'error')
      server.use(handler)
      const asked = vi.fn()
      server.events.on('request:start', asked)
      const { unmount } = renderWithProviders(<Harness />)
      await screen.findByTestId('harness')
      act(() => bus.emit('play-item', { libraryItemId: 'li1' }))
      await waitFor(() => expect(asked).toHaveBeenCalledTimes(_name === 'item' ? 1 : 2))
      unmount()
      answer.resolve()
      await new Promise((r) => setTimeout(r, 50))
      server.events.removeAllListeners()
      expect(document.getElementById('audio-player')).toBeNull()
      expect(media.play).not.toHaveBeenCalled()
      expect(usePlayerStore.getState()).toMatchObject({ streamLibraryItem: null, playbackSessionId: null })
      expect(error).not.toHaveBeenCalled()
    })
  })

  it('shows one persistent toast after 4 failed syncs', async () => {
    const error = vi.spyOn(toast, 'error')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    server.use(http.post(apiPath('/api/session/:id/sync'), () => new HttpResponse(null, { status: 500 })))
    renderWithProviders(<Harness />)
    await playItem('li1')
    act(() => media.audio().pause())
    for (const t of [10, 20, 30, 40]) act(() => bus.emit('playback-seek', t))
    await waitFor(() => expect(error).toHaveBeenCalledTimes(1))
    expect(error).toHaveBeenCalledWith('Progress is not being synced, restart playback', { timeout: false })
  })
})
