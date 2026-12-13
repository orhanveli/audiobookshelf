import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { routerBasePath } from '@/config'
import * as download from '@/lib/download'
import { useSession } from '@/stores/session'
import { renderApp } from '@/test/app'
import { installFakeMedia } from '@/test/fake-media'
import { apiPath, server } from '@/test/msw'

const share = (extra: object = {}) => ({
  id: 'sh1',
  mediaItemId: 'b1',
  mediaItemType: 'book',
  slug: 'abc',
  expiresAt: null,
  createdAt: '',
  updatedAt: '',
  isDownloadable: true,
  playbackSession: {
    displayTitle: 'Shared Book',
    displayAuthor: 'Some Author',
    coverPath: '/metadata/cover.jpg',
    coverAspectRatio: 1,
    currentTime: 42,
    duration: 100,
    chapters: [
      { id: 0, start: 0, end: 50, title: 'One' },
      { id: 1, start: 50, end: 100, title: 'Two' }
    ],
    audioTracks: [{ index: 1, startOffset: 0, duration: 100, title: 'a.mp3', contentUrl: `${routerBasePath}/public/share/abc/track/1`, mimeType: 'audio/mpeg', metadata: {} }]
  },
  ...extra
})

let media: ReturnType<typeof installFakeMedia>
beforeEach(() => {
  media = installFakeMedia()
  vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => vi.useRealTimers())

function setup(path = '/share/abc', response: () => Response = () => HttpResponse.json(share())) {
  const requests: { url: string; auth: string | null; body?: unknown }[] = []
  server.use(
    http.get(apiPath('/public/share/:slug'), ({ request }) => {
      requests.push({ url: request.url, auth: request.headers.get('authorization') })
      return response()
    }),
    http.patch(apiPath('/public/share/:slug/progress'), async ({ request }) => {
      requests.push({ url: request.url, auth: request.headers.get('authorization'), body: await request.json() })
      return HttpResponse.json({})
    })
  )
  return { requests, ...renderApp(path) }
}

const space = () => fireEvent.keyDown(window, { key: ' ', keyCode: 32 })

describe('public share page', () => {
  it('loads the share with ?t, never sends the user token, and shows the cover, title and author', async () => {
    // A signed-in browser opening a share link: still no Authorization header.
    useSession.setState({ accessToken: 'secret-token' })
    const { requests } = setup('/share/abc?t=12')
    expect(await screen.findByText('Shared Book')).toBeInTheDocument()
    expect(screen.getByText('Some Author')).toBeInTheDocument()
    expect(requests).toEqual([{ url: expect.stringMatching(/\/public\/share\/abc\?t=12$/), auth: null }])
    expect(document.querySelector('img')?.getAttribute('src')).toBe(`${routerBasePath}/public/share/abc/cover`)
    expect(document.getElementById('audio-player')?.getAttribute('src')).toBe(`${routerBasePath}/public/share/abc/track/1`)
  })

  it('a ?t that is not a number is not sent', async () => {
    const { requests } = setup('/share/abc?t=soon')
    await screen.findByText('Shared Book')
    expect(requests[0].url).toMatch(/\/public\/share\/abc$/)
  })

  it('a missing or expired share shows the legacy 404 message', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    setup('/share/gone', () => new HttpResponse('Media item share not found', { status: 404 }))
    expect(await screen.findByText('Media item not found or expired')).toBeInTheDocument()
    expect(screen.getByText('404')).toBeInTheDocument()
  })

  it('Space toggles play once loaded; playback starts at the saved time', async () => {
    setup()
    await screen.findByText('Shared Book')
    space()
    expect(media.play).not.toHaveBeenCalled()
    act(() => media.fire('loadedmetadata'))
    expect(media.audio().currentTime).toBe(42)
    space()
    expect(media.play).toHaveBeenCalledTimes(1)
    space()
    expect(media.pause).toHaveBeenCalledTimes(1)
  })

  it('while playing, progress is PATCHed every 30 s of listening (no token)', async () => {
    useSession.setState({ accessToken: 'secret-token' })
    const { requests } = setup()
    await screen.findByText('Shared Book')
    act(() => media.fire('loadedmetadata'))
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    space()
    act(() => vi.advanceTimersByTime(29_000))
    expect(requests.filter((r) => r.body)).toEqual([])
    act(() => vi.advanceTimersByTime(1_000))
    vi.useRealTimers()
    await waitFor(() => expect(requests.filter((r) => r.body)).toEqual([{ url: expect.stringMatching(/\/public\/share\/abc\/progress$/), auth: null, body: { currentTime: 42 } }]))
  })

  it('the download button downloads /public/share/:slug/download under the base path', async () => {
    const downloadFile = vi.spyOn(download, 'downloadFile').mockImplementation(() => {})
    setup()
    fireEvent.click(await screen.findByRole('button', { name: 'Download' }))
    expect(downloadFile).toHaveBeenCalledWith(`${routerBasePath}/public/share/abc/download`)
  })

  it('no cover path uses the placeholder; not downloadable hides the button', async () => {
    setup('/share/abc', () => HttpResponse.json(share({ isDownloadable: false, playbackSession: { ...share().playbackSession, coverPath: null } })))
    await screen.findByText('Shared Book')
    expect(document.querySelector('img')?.getAttribute('src')).toBe(`${routerBasePath}/book_placeholder.jpg`)
    expect(screen.queryByRole('button', { name: 'Download' })).toBeNull()
  })
})
