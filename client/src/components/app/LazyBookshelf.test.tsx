import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { computeShelfLayout } from '@/lib/bookshelf-layout'
import { Constants } from '@/lib/constants'
import { useSession } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { updateUserSettings } from '@/stores/user-settings'
import { LIBRARY_ID, makeBook, setupLibrary } from '@/test/bookshelf'
import { fakeSocketModule, sockets } from '@/test/fake-socket'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'

vi.mock('socket.io-client', () => fakeSocketModule())

const { SocketProvider } = await import('@/lib/socket')
const { LazyBookshelf } = await import('./LazyBookshelf')

// 1440×900 bookshelf, 120×192 cards (standard covers): 9 per shelf, 232px shelves, 6 shelves a page, 54 per fetch
const TOTAL = 200
const INCLUDE = 'minified=1&include=rssfeed,numEpisodesIncomplete,share'
let scrollTop = 0
let requests: URL[] = []
let width = 1440
let bookExtra: Parameters<typeof makeBook>[0] = {}

class MockResizeObserver {
  constructor(private cb: ResizeObserverCallback) {}
  observe(el: Element) {
    const isDummy = el instanceof HTMLElement && el.dataset.testid === 'bookshelf-dummy'
    const entry = { target: el, borderBoxSize: [{ inlineSize: isDummy ? 120 : 0, blockSize: isDummy ? 192 : 0 }] } as unknown as ResizeObserverEntry
    queueMicrotask(() => this.cb([entry], this as unknown as ResizeObserver))
  }
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  scrollTop = 0
  requests = []
  bookExtra = {}
  width = 1440
  sockets.length = 0
  window.history.replaceState(null, '', '/')
  vi.stubGlobal('ResizeObserver', MockResizeObserver)
  const isShelf = (el: HTMLElement) => el.id === 'bookshelf'
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return isShelf(this) ? width : 0
  })
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return isShelf(this) ? 900 : 0
  })
  vi.spyOn(HTMLElement.prototype, 'scrollTop', 'get').mockImplementation(function (this: HTMLElement) {
    return isShelf(this) ? scrollTop : 0
  })
  vi.spyOn(HTMLElement.prototype, 'scrollTop', 'set').mockImplementation(function (this: HTMLElement, v: number) {
    if (isShelf(this)) scrollTop = v
  })
  server.use(
    http.get(apiPath(`/api/libraries/${LIBRARY_ID}/items`), ({ request }) => {
      const url = new URL(request.url)
      requests.push(url)
      const limit = Number(url.searchParams.get('limit'))
      const page = Number(url.searchParams.get('page'))
      const results = Array.from({ length: Math.max(0, Math.min(limit, TOTAL - page * limit)) }, (_, i) => makeBook({ ...bookExtra, id: `li-${page * limit + i}` }))
      return HttpResponse.json({ results, total: TOTAL, limit, page })
    })
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function renderShelf({ page = '', seriesId, bookshelfView = Constants.BookshelfView.STANDARD }: { page?: string; seriesId?: string; bookshelfView?: number } = {}) {
  setupLibrary({ square: false })
  useSession.getState().setAccessToken('t')
  useSession.setState({ serverSettings: { ...useSession.getState().serverSettings, bookshelfView } as never })
  const result = renderWithProviders(
    <SocketProvider>
      <LazyBookshelf page={page} seriesId={seriesId} />
    </SocketProvider>
  )
  await waitFor(() => expect(requests).toHaveLength(1))
  await waitFor(() => expect(document.getElementById('book-card-0')).not.toBeNull())
  return result
}

const pageOf = (u: URL) => Number(u.searchParams.get('page'))

async function scrollTo(top: number) {
  scrollTop = top
  fireEvent.scroll(document.getElementById('bookshelf') as HTMLElement)
  await act(() => new Promise((r) => setTimeout(r, 40)))
}

describe('LazyBookshelf', () => {
  test('two scroll events covering page 0 make one request for page 0', async () => {
    await renderShelf()
    expect(requests[0].search).toBe(`?sort=media.metadata.title&desc=0&limit=54&page=0&${INCLUDE}`)
    // Shelves 0–4 (entities 0–44) stay inside page 0
    await scrollTo(10)
    await scrollTo(20)
    expect(requests.map(pageOf)).toEqual([0])
    expect(window.location.search).toBe('?sort=media.metadata.title&desc=0')
  })

  test('scrolling to the end requests each page once', async () => {
    await renderShelf()
    // 23 shelves × 232px; step one viewport at a time like a user would
    for (let top = 0; top <= 23 * 232 - 900; top += 450) await scrollTo(top)
    await scrollTo(23 * 232 - 900)
    await waitFor(() => expect(requests.map(pageOf)).toEqual([0, 1, 2, 3]))
    for (const [page, url] of requests.entries()) expect(url.search).toBe(`?sort=media.metadata.title&desc=0&limit=54&page=${page}&${INCLUDE}`)
    await waitFor(() => expect(document.getElementById(`book-card-${TOTAL - 1}`)).not.toBeNull())
  })

  test('changing the sort resets and refetches page 0', async () => {
    await renderShelf()
    act(() => updateUserSettings({ orderBy: 'addedAt', orderDesc: true }))
    await waitFor(() => expect(requests).toHaveLength(2))
    expect(requests[1].search).toBe(`?sort=addedAt&desc=1&limit=54&page=0&${INCLUDE}`)
    expect(window.location.search).toBe('?sort=addedAt&desc=1')
  })

  test('socket item_added resets', async () => {
    await renderShelf()
    await waitFor(() => expect(sockets).toHaveLength(1))
    sockets[0].trigger('item_added', makeBook({ id: 'new' }))
    await waitFor(() => expect(requests).toHaveLength(2))
    expect(requests.map(pageOf)).toEqual([0, 0])
  })

  test('shift-click selects the range', async () => {
    await renderShelf()
    const radio = (i: number) => document.querySelector(`#book-card-${i} [data-testid="selectedRadioButton"]`) as HTMLElement
    fireEvent.click(radio(2))
    fireEvent.click(radio(5), { shiftKey: true })
    expect(useUiStore.getState().selectedMediaItems.map((i) => i.id)).toEqual(['li-2', 'li-3', 'li-4', 'li-5'])
    expect(useUiStore.getState().selectedMediaItems[0]).toEqual({ id: 'li-2', mediaType: 'book', hasTracks: 1 })
  })

  test('shift-click selects a range that scrolled out of view (legacy: every card created since the last reset)', async () => {
    await renderShelf()
    const radio = (i: number) => document.querySelector(`#book-card-${i} [data-testid="selectedRadioButton"]`) as HTMLElement
    fireEvent.click(radio(2))
    // Step down like a user so every shelf on the way is mounted, then let postScroll unmount the first shelves
    for (let top = 450; top <= 2700; top += 450) await scrollTo(top)
    await act(() => new Promise((r) => setTimeout(r, 600)))
    expect(document.getElementById('book-card-2')).toBeNull()
    await waitFor(() => expect(document.getElementById('book-card-110')).not.toBeNull())
    fireEvent.click(radio(110), { shiftKey: true })
    expect(useUiStore.getState().selectedMediaItems.map((i) => i.id)).toEqual(Array.from({ length: 109 }, (_, i) => `li-${i + 2}`))
  })

  test('share_open updates a card that scrolled out of view; it shows the share when it comes back', async () => {
    await renderShelf()
    await scrollTo(450)
    await scrollTo(900)
    await act(() => new Promise((r) => setTimeout(r, 600)))
    expect(document.getElementById('book-card-0')).toBeNull()
    await waitFor(() => expect(sockets).toHaveLength(1))
    act(() => sockets[0].trigger('share_open', { id: 's1', mediaItemId: 'book1', mediaItemType: 'book', slug: 'x', expiresAt: 0 }))
    await scrollTo(0)
    await waitFor(() => expect(document.getElementById('book-card-0')).not.toBeNull())
    expect(document.querySelector('#book-card-0 [data-testid="mediaItemShare"]')).not.toBeNull()
  })

  test('series-books cards get no sort line and no "Remove Series from Continue Series"', async () => {
    bookExtra = { addedAt: 1700000000000, metadata: { series: { id: 'se1', name: 'The Lord of the Rings', sequence: '1' } } }
    act(() => updateUserSettings({ orderBy: 'addedAt' }))
    const { user } = await renderShelf({ page: 'series-books', seriesId: 'se1', bookshelfView: Constants.BookshelfView.DETAIL })
    expect(requests[0].searchParams.get('filter')).toBe(`series.${btoa('se1')}`)
    expect(document.querySelector('#book-card-0 [data-testid="line3"]')).toBeNull()
    fireEvent.mouseOver(document.getElementById('book-card-0') as HTMLElement)
    await user.click(document.querySelector('#book-card-0 [data-testid="moreButton"]') as HTMLElement)
    expect(screen.queryByRole('menuitem', { name: 'Remove Series from Continue Series' })).toBeNull()
    expect(screen.getAllByRole('menuitem').length).toBeGreaterThan(0)
  })

  test('the library items still get the sort line', async () => {
    bookExtra = { addedAt: 1700000000000 }
    act(() => updateUserSettings({ orderBy: 'addedAt' }))
    await renderShelf({ bookshelfView: Constants.BookshelfView.DETAIL })
    expect(document.querySelector('#book-card-0 [data-testid="line3"]')?.textContent).toMatch(/^Added /)
  })

  test('a window resize recomputes the shelves and page size; no (page, limit) is requested twice', async () => {
    await renderShelf()
    width = 1000
    // 6 per shelf, 6 shelves a page: 36 per fetch
    expect(computeShelfLayout({ bookshelfWidth: 1000, viewportHeight: 900, cardWidth: 120, cardHeight: 192, sizeMultiplier: 1, isDetailView: false }).booksPerFetch).toBe(36)
    window.dispatchEvent(new Event('resize'))
    await waitFor(() => expect(document.querySelector('#shelf-1 #book-card-6')).not.toBeNull())
    // Entities 0–35 came with the first page of 54: nothing to request
    expect(requests).toHaveLength(1)
    await scrollTo(2000)
    await waitFor(() => expect(requests).toHaveLength(3))
    expect(
      requests
        .slice(1)
        .map((u) => u.search)
        .sort()
    ).toEqual([1, 2].map((page) => `?sort=media.metadata.title&desc=0&limit=36&page=${page}&${INCLUDE}`))
    window.dispatchEvent(new Event('resize'))
    await act(() => new Promise((r) => setTimeout(r, 300)))
    expect(requests).toHaveLength(3)
  })

  test('Back restores scrollTop from lastBookshelfScrollData', async () => {
    const first = await renderShelf()
    await scrollTo(700)
    first.unmount()
    expect(useUiStore.getState().lastBookshelfScrollData['']).toEqual({ scrollTop: 700, path: '/?sort=media.metadata.title&desc=0' })
    scrollTop = 0
    requests = []
    renderWithProviders(
      <SocketProvider>
        <LazyBookshelf page="" />
      </SocketProvider>
    )
    await waitFor(() => expect(scrollTop).toBe(700))
  })
})
