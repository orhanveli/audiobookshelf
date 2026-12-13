import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw/http'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { qk } from '@/api/keys'
import { ensureLibrary } from '@/api/libraries'
import { queryClient } from '@/api/query-client'
import type { AuthorWithItems } from '@/api/types/collections'
import { useLibraryStore } from '@/stores/library'
import { useUiStore } from '@/stores/ui'
import { makeLibrary, makeUser, renderApp, signIn, useAppHandlers } from '@/test/app'
import { makeBook } from '@/test/collections-fixtures'
import { fakeSocketModule, sockets } from '@/test/fake-socket'
import { apiPath, server } from '@/test/msw'

vi.mock('socket.io-client', () => fakeSocketModule())
// Pass-through spy: the route's ensureLibrary call is what the filter-data branch adds.
vi.mock('@/api/libraries', async (orig) => {
  const mod = await orig<typeof import('@/api/libraries')>()
  return { ...mod, ensureLibrary: vi.fn(mod.ensureLibrary) }
})

const author: AuthorWithItems = {
  id: 'au1',
  asin: null,
  name: 'Author A',
  description: 'Writes books',
  imagePath: null,
  libraryId: 'lib1',
  addedAt: 0,
  updatedAt: 0,
  libraryItems: [makeBook('b1', 'Book One'), makeBook('b2', 'Book Two')],
  series: [{ id: 'se1', name: 'Saga', items: [makeBook('b1', 'Book One')] }]
}

function serveAuthor() {
  const requests: string[] = []
  server.use(
    http.get(apiPath('/api/authors/au1'), ({ request }) => {
      requests.push(new URL(request.url).search)
      return HttpResponse.json(author)
    })
  )
  return requests
}

beforeEach(() => {
  useAppHandlers()
  vi.mocked(ensureLibrary).mockClear()
})

describe('author page', () => {
  test('loads the author with ?include=items,series and shows the books and series shelves', async () => {
    signIn(makeUser('root'))
    const requests = serveAuthor()
    renderApp('/author/au1')
    expect(await screen.findByRole('heading', { name: 'Author A' })).toBeInTheDocument()
    expect(requests).toEqual(['?include=items,series'])
    expect(screen.getByText('Writes books')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '2 Books' })).toHaveAttribute('href', expect.stringMatching(/\/library\/lib1\/bookshelf\?filter=authors\.YXUx$/))
    expect(screen.getByRole('link', { name: 'Saga' })).toHaveAttribute('href', expect.stringMatching(/\/library\/lib1\/series\/se1$/))
  })

  test('an unknown author goes to the authors shelf', async () => {
    signIn(makeUser('root'))
    server.use(http.get(apiPath('/api/authors/nope'), () => new HttpResponse('Not found', { status: 404 })))
    const { router } = renderApp('/author/nope')
    await waitFor(() => expect(router.state.location.pathname).toBe('/library/lib1/bookshelf/authors'))
  })

  test('edit opens the author modal (update permission only)', async () => {
    signIn(makeUser('root'))
    serveAuthor()
    renderApp('/author/au1')
    await screen.findByRole('heading', { name: 'Author A' })
    await userEvent.setup().click(screen.getByRole('button', { name: 'Edit' }))
    expect(useUiStore.getState().modals.editAuthor?.author.id).toBe('au1')
  })

  test('no edit button without update permission', async () => {
    signIn(makeUser('user', { permissions: { download: true, update: false, delete: false, upload: false, accessAllLibraries: true, accessAllTags: true, accessExplicitContent: true } }))
    serveAuthor()
    renderApp('/author/au1')
    await screen.findByRole('heading', { name: 'Author A' })
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
  })

  test('author_updated keeps the shelves; author_removed goes to the authors shelf', async () => {
    signIn(makeUser('root'))
    serveAuthor()
    const { router } = renderApp('/author/au1')
    await screen.findByRole('heading', { name: 'Author A' })
    const { libraryItems: _items, series: _series, ...plain } = author
    sockets.at(-1)?.trigger('author_updated', { ...plain, name: 'Renamed' })
    expect(await screen.findByRole('heading', { name: 'Renamed' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '2 Books' })).toBeInTheDocument()
    sockets.at(-1)?.trigger('author_removed', { id: 'au1', libraryId: 'lib1' })
    await waitFor(() => expect(router.state.location.pathname).toBe('/library/lib1/bookshelf/authors'))
  })

  test('an author of the current library still loads the library when there is no filter data', async () => {
    signIn(makeUser('root'))
    expect(queryClient.getQueryData(qk.library('lib1'))).toBeUndefined()
    serveAuthor()
    renderApp('/author/au1')
    await screen.findByRole('heading', { name: 'Author A' })
    expect(ensureLibrary).toHaveBeenCalledWith('lib1')
  })

  test('an author of another library switches to that library', async () => {
    useAppHandlers([makeLibrary('lib1'), makeLibrary('lib2')])
    signIn(makeUser('root'))
    queryClient.setQueryData(qk.library('lib1'), { library: makeLibrary('lib1'), filterdata: {} })
    server.use(http.get(apiPath('/api/authors/au1'), () => HttpResponse.json({ ...author, libraryId: 'lib2' })))
    renderApp('/author/au1')
    await screen.findByRole('heading', { name: 'Author A' })
    expect(ensureLibrary).toHaveBeenCalledWith('lib2')
    expect(useLibraryStore.getState().currentLibraryId).toBe('lib2')
  })
})
