import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Constants } from '@/lib/constants'
import { Page as SearchPage } from '@/pages/library/$library/search'
import { useSession } from '@/stores/session'
import { LIBRARY_ID, makeBook, setupLibrary } from '@/test/bookshelf'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { BookShelfCategorized } from './BookShelfCategorized'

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
    server.use(http.get(apiPath(`/api/libraries/${LIBRARY_ID}/personalized`), () => HttpResponse.json([])))
    server.use(http.get(apiPath('/api/tasks'), () => HttpResponse.json({ tasks: [] })))
    renderWithProviders(<BookShelfCategorized />)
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
})
