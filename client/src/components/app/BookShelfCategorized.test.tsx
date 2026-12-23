import { screen, waitFor } from '@testing-library/react'
import { useNavigate } from '@tanstack/react-router'
import { http, HttpResponse } from 'msw/http'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Constants } from '@/lib/constants'
import { Page as SearchPage } from '@/pages/library/$library/search'
import { SocketProvider } from '@/lib/socket'
import { useSession } from '@/stores/session'
import { LIBRARY_ID, makeBook, setupLibrary } from '@/test/bookshelf'
import { sockets } from '@/test/fake-socket'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { BookShelfCategorized } from './BookShelfCategorized'

vi.mock('socket.io-client', async () => (await import('@/test/fake-socket')).fakeSocketModule())

const shelves = [
  { id: 'continue-listening', label: 'Continue Listening', labelStringKey: 'LabelContinueListening', type: 'book', entities: [makeBook()] },
  { id: 'recently-added', label: 'Recently Added', labelStringKey: 'LabelRecentlyAdded', type: 'book', entities: [makeBook({ id: '2' }), makeBook({ id: '3' })] },
  { id: 'genres', label: 'Genres', labelStringKey: 'LabelGenres', type: 'tags', entities: [] }
]

let requested: URL[] = []
beforeEach(() => {
  requested = []
  server.use(
    http.get(apiPath(`/api/libraries/${LIBRARY_ID}/personalized`), ({ request }) => {
      requested.push(new URL(request.url))
      return HttpResponse.json(shelves)
    })
  )
})
afterEach(() => vi.unstubAllGlobals())

function setHomeView(homeBookshelfView: number) {
  useSession.setState({ serverSettings: { ...useSession.getState().serverSettings, homeBookshelfView } as never })
}

function serveNoShelves(items: () => Response) {
  server.use(
    http.get(apiPath(`/api/libraries/${LIBRARY_ID}/personalized`), () => HttpResponse.json([])),
    http.get(apiPath(`/api/libraries/${LIBRARY_ID}/items`), items)
  )
}

describe('BookShelfCategorized', () => {
  test.each([
    [3240, '&limit=15'],
    [2880, '&limit=12'],
    [2879, '']
  ])('at %ipx the personalized request adds %j', async (width, limit) => {
    vi.stubGlobal('innerWidth', width)
    setupLibrary()
    renderWithProviders(<BookShelfCategorized />)
    await waitFor(() => expect(requested).toHaveLength(1))
    expect(requested[0].search).toBe(`?include=rssfeed,numEpisodesIncomplete,share${limit}`)
  })

  test('the DETAIL home view renders an ItemSlider per supported shelf', async () => {
    setupLibrary()
    setHomeView(Constants.BookshelfView.DETAIL)
    renderWithProviders(<BookShelfCategorized />)
    expect(await screen.findByRole('heading', { name: 'Continue Listening' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Recently Added' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Genres' })).toBeNull()
    expect(screen.getAllByTestId('slider')).toHaveLength(2)
    expect(document.querySelectorAll('.categoryPlacard')).toHaveLength(0)
  })

  test('the STANDARD home view renders shelf rows with placards', async () => {
    setupLibrary()
    setHomeView(Constants.BookshelfView.STANDARD)
    renderWithProviders(<BookShelfCategorized />)
    expect(await screen.findByRole('heading', { name: 'Recently Added' })).toBeInTheDocument()
    expect(screen.queryAllByTestId('slider')).toHaveLength(0)
    expect(document.querySelectorAll('.categorizedBookshelfRow')).toHaveLength(2)
    expect(document.getElementById('book-card-1')).not.toBeNull()
  })

  test('an empty library offers the scanner to admins', async () => {
    setupLibrary()
    serveNoShelves(() => HttpResponse.json({ results: [], total: 0 }))
    const tasksRequested = vi.fn()
    server.use(
      http.get(apiPath('/api/tasks'), () => {
        tasksRequested()
        return HttpResponse.json({ tasks: [] })
      })
    )
    renderWithProviders(<BookShelfCategorized />)
    expect(await screen.findByText('Scan Library')).toBeInTheDocument()
    // Reads the cached tasks (legacy tasks store) without requesting them
    await new Promise((r) => setTimeout(r, 100))
    expect(tasksRequested).not.toHaveBeenCalled()
  })

  test.each([
    ['has items', () => HttpResponse.json({ results: [], total: 33 })],
    ['cannot be counted', () => new HttpResponse(null, { status: 500 })]
  ])('no shelves while the library %s: links to the library instead of calling it empty', async (_, items) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    setupLibrary()
    serveNoShelves(items)
    renderWithProviders(<BookShelfCategorized />)
    expect(await screen.findByText('Nothing new here. Browse everything in your library.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Library' })).toHaveAttribute('href', `/library/${LIBRARY_ID}/bookshelf`)
    expect(screen.queryByText('Scan Library')).toBeNull()
  })

  test('removing the last item while no shelf shows turns the home into the empty library', async () => {
    setupLibrary()
    let total = 1
    serveNoShelves(() => HttpResponse.json({ results: [], total }))
    renderWithProviders(
      <SocketProvider>
        <BookShelfCategorized />
      </SocketProvider>
    )
    expect(await screen.findByText('Nothing new here. Browse everything in your library.')).toBeInTheDocument()
    total = 0
    sockets.at(-1)!.trigger('item_removed', { id: '1', libraryId: LIBRARY_ID })
    expect(await screen.findByText('Scan Library')).toBeInTheDocument()
  })

  test('the search page builds its shelves from /search?q=', async () => {
    setupLibrary()
    setHomeView(Constants.BookshelfView.DETAIL)
    const searched = vi.fn()
    server.use(
      http.get(apiPath(`/api/libraries/${LIBRARY_ID}/search`), ({ request }) => {
        searched(new URL(request.url).searchParams.get('q'))
        return HttpResponse.json({ book: [{ libraryItem: makeBook() }], authors: [{ id: 'au1', name: 'Jane Austen', numBooks: 2 }], series: [], tags: [{ name: 'Classics', books: [] }], narrators: [], podcast: [], episodes: [] })
      })
    )
    renderWithProviders(<SearchPage />, { path: '/library/library-123/search?q=jane%20a' })
    expect(await screen.findByRole('heading', { name: 'Books' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Authors' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Tags' })).toBeNull()
    expect(searched).toHaveBeenCalledWith('jane a')
    expect(requested).toHaveLength(0)
  })

  test('a search without results says so', async () => {
    setupLibrary()
    server.use(http.get(apiPath(`/api/libraries/${LIBRARY_ID}/search`), () => HttpResponse.json({})))
    renderWithProviders(<SearchPage />, { path: '/library/library-123/search?q=zzz' })
    expect(await screen.findByText('No search results for "zzz"')).toBeInTheDocument()
  })

  test('a new query keeps the old results on screen and shows the new query until it answers', async () => {
    setupLibrary()
    let answer: (() => void) | null = null
    server.use(
      http.get(apiPath(`/api/libraries/${LIBRARY_ID}/search`), async ({ request }) => {
        const q = new URL(request.url).searchParams.get('q')
        if (q === 'next') await new Promise<void>((r) => (answer = r))
        return HttpResponse.json(q === 'next' ? { book: [{ libraryItem: makeBook() }] } : {})
      })
    )
    function NextQuery() {
      const navigate = useNavigate()
      return <button onClick={() => void navigate({ href: '/library/library-123/search?q=next' })}>next</button>
    }
    const { user } = renderWithProviders(
      <>
        <SearchPage />
        <NextQuery />
      </>,
      { path: '/library/library-123/search?q=zzz' }
    )
    expect(await screen.findByText('No search results for "zzz"')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'next' }))
    expect(await screen.findByText('Search results for "next"')).toBeInTheDocument()
    expect(screen.getByText('No search results for "next"')).toBeInTheDocument()
    await waitFor(() => expect(answer).not.toBeNull())
    answer!()
    expect(await screen.findByRole('heading', { name: 'Books' })).toBeInTheDocument()
  })
})
