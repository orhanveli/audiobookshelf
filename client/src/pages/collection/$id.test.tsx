import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw/http'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { collectionKeys } from '@/api/collections'
import { queryClient } from '@/api/query-client'
import type { ExpandedCollection } from '@/api/types/collections'
import { bus } from '@/lib/bus'
import { toast } from '@/lib/toast'
import { useSession } from '@/stores/session'
import { useLibraryStore } from '@/stores/library'
import { useUiStore } from '@/stores/ui'
import { makeLibrary, makeUser, renderApp, signIn, useAppHandlers } from '@/test/app'
import { makeBook, makeCollection } from '@/test/collections-fixtures'
import { fakeSocketModule, sockets } from '@/test/fake-socket'
import { apiPath, server } from '@/test/msw'

vi.mock('socket.io-client', () => fakeSocketModule())

let dnd: { onDragEnd: (e: { active: { id: string }; over: { id: string } | null }) => void }
vi.mock('@dnd-kit/core', async (orig) => ({
  ...(await orig<typeof import('@dnd-kit/core')>()),
  DndContext: (props: typeof dnd & { children: React.ReactNode }) => {
    dnd = props
    return <>{props.children}</>
  }
}))

function serveCollection(collection: ExpandedCollection) {
  const requests: string[] = []
  server.use(
    http.get(apiPath(`/api/collections/${collection.id}`), ({ request }) => {
      requests.push(new URL(request.url).search)
      return HttpResponse.json(collection)
    })
  )
  return requests
}

function confirmPrompt(confirmed = true) {
  const options = useUiStore.getState().confirm
  if (!options) throw new Error('no confirm prompt')
  act(() => options.callback(confirmed))
  return options
}

beforeEach(() => {
  useAppHandlers()
})

describe('collection page', () => {
  test('loads the collection with ?include=rssfeed and shows its books', async () => {
    signIn(makeUser('root'))
    const requests = serveCollection(makeCollection())
    renderApp('/collection/col1')
    expect(await screen.findByRole('heading', { name: 'My Collection' })).toBeInTheDocument()
    expect(requests).toEqual(['?include=rssfeed'])
    expect(screen.getByText('Collection description')).toBeInTheDocument()
    expect(screen.getAllByRole('link', { name: /^Book (One|Two|Three)$/ }).map((l) => l.textContent)).toEqual(['Book One', 'Book Two', 'Book Three'])
  })

  test('an unknown collection goes home', async () => {
    signIn(makeUser('root'))
    server.use(http.get(apiPath('/api/collections/nope'), () => new HttpResponse('Not found', { status: 404 })))
    const { router } = renderApp('/collection/nope')
    // `/` resolves to the current library's home for a signed-in user.
    await waitFor(() => expect(router.state.location.pathname).toBe('/library/lib1'))
  })

  test('drag reorder sends the CollectionBooksTable body', async () => {
    signIn(makeUser('root'))
    serveCollection(makeCollection())
    let body: unknown
    server.use(
      http.patch(apiPath('/api/collections/col1'), async ({ request }) => {
        body = await request.json()
        return HttpResponse.json(makeCollection())
      })
    )
    renderApp('/collection/col1')
    await screen.findByRole('heading', { name: 'My Collection' })
    act(() => dnd.onDragEnd({ active: { id: 'b3' }, over: { id: 'b1' } }))
    await waitFor(() => expect(body).toEqual({ books: ['b3', 'b1', 'b2'] }))
    expect(screen.getAllByRole('link', { name: /^Book (One|Two|Three)$/ }).map((l) => l.textContent)).toEqual(['Book Three', 'Book One', 'Book Two'])
  })

  test('remove book sends DELETE /api/collections/:id/book/:bookId', async () => {
    signIn(makeUser('root'))
    serveCollection(makeCollection())
    const removed = vi.fn()
    server.use(
      http.delete(apiPath('/api/collections/col1/book/:bookId'), ({ params }) => {
        removed(params.bookId)
        return HttpResponse.json(makeCollection())
      })
    )
    const success = vi.spyOn(toast, 'success')
    renderApp('/collection/col1')
    await screen.findByRole('heading', { name: 'My Collection' })
    const user = userEvent.setup()
    const row = screen.getAllByTestId('collection-book-row')[1]
    await user.click(within(row).getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(removed).toHaveBeenCalledWith('b2'))
    await waitFor(() => expect(success).toHaveBeenCalledWith('Item removed from collection'))
  })

  test('a user without update permission sees no edit or remove buttons on the rows', async () => {
    signIn(makeUser('user', { permissions: { download: true, update: false, delete: false, upload: false, accessAllLibraries: true, accessAllTags: true, accessExplicitContent: true } }))
    serveCollection(makeCollection())
    renderApp('/collection/col1')
    await screen.findByRole('heading', { name: 'My Collection' })
    const row = screen.getAllByTestId('collection-book-row')[0]
    expect(within(row).queryByRole('button', { name: 'Remove' })).toBeNull()
    expect(within(row).queryByRole('button', { name: 'Edit' })).toBeNull()
  })

  test('create playlist from collection posts and opens the new playlist', async () => {
    signIn(makeUser('root'))
    serveCollection(makeCollection())
    const posted = vi.fn()
    server.use(
      http.post(apiPath('/api/playlists/collection/col1'), () => {
        posted()
        return HttpResponse.json({ id: 'pl9' })
      }),
      http.get(apiPath('/api/playlists/pl9'), () => HttpResponse.json({ id: 'pl9', libraryId: 'lib1', userId: 'root-id', name: 'From collection', description: null, coverPath: null, items: [], lastUpdate: 0, createdAt: 0 }))
    )
    const { router } = renderApp('/collection/col1')
    await screen.findByRole('heading', { name: 'My Collection' })
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'More' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Create playlist from collection' }))
    await waitFor(() => expect(posted).toHaveBeenCalled())
    await waitFor(() => expect(router.state.location.pathname).toBe('/playlist/pl9'))
  })

  test('delete asks to confirm, sends DELETE, and the collection_removed event goes to the collections shelf', async () => {
    signIn(makeUser('root'))
    serveCollection(makeCollection())
    const deleted = vi.fn()
    server.use(
      http.delete(apiPath('/api/collections/col1'), () => {
        deleted()
        return HttpResponse.json({})
      })
    )
    const { router } = renderApp('/collection/col1')
    await screen.findByRole('heading', { name: 'My Collection' })
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'More' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }))
    expect(useUiStore.getState().confirm?.message).toBe('Are you sure you want to remove collection "My Collection"?')
    confirmPrompt()
    await waitFor(() => expect(deleted).toHaveBeenCalled())
    sockets.at(-1)?.trigger('collection_removed', makeCollection())
    await waitFor(() => expect(router.state.location.pathname).toBe('/library/lib1/bookshelf/collections'))
  })

  test('a user without delete permission gets no Delete in the menu', async () => {
    signIn(makeUser('user', { permissions: { download: true, update: true, delete: false, upload: false, accessAllLibraries: true, accessAllTags: true, accessExplicitContent: true } }))
    serveCollection(makeCollection())
    renderApp('/collection/col1')
    await screen.findByRole('heading', { name: 'My Collection' })
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'More' }))
    expect(await screen.findByRole('menuitem', { name: 'Create playlist from collection' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Delete' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'Open RSS Feed' })).toBeNull()
  })

  test('play all queues from the first unfinished playable book like legacy', async () => {
    signIn(makeUser('root', { mediaProgress: [{ id: 'p1', libraryItemId: 'b1', episodeId: null, isFinished: true } as never] }))
    serveCollection(makeCollection({ books: [makeBook('b1', 'Book One'), makeBook('b2', 'Book Two', { tracks: [] }), makeBook('b3', 'Book Three', { duration: 50 })] }))
    const play = vi.fn()
    const off = bus.on('play-item', play)
    renderApp('/collection/col1')
    await screen.findByRole('heading', { name: 'My Collection' })
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: /Play All/ }))
    expect(play).toHaveBeenCalledWith({
      libraryItemId: 'b3',
      queueItems: [{ libraryItemId: 'b3', libraryId: 'lib1', episodeId: null, title: 'Book Three', subtitle: 'Author A', caption: '', duration: 50, coverPath: '/covers/b3.jpg' }]
    })
    off()
  })

  test('the socket collection_updated event updates the page', async () => {
    signIn(makeUser('root'))
    serveCollection(makeCollection())
    renderApp('/collection/col1')
    await screen.findByRole('heading', { name: 'My Collection' })
    sockets.at(-1)?.trigger('collection_updated', makeCollection({ name: 'Renamed', books: [makeBook('b2', 'Book Two')] }))
    expect(await screen.findByRole('heading', { name: 'Renamed' })).toBeInTheDocument()
    expect(screen.getAllByTestId('collection-book-row')).toHaveLength(1)
  })

  test('the edit button opens the collection edit modal; the RSS button opens the feed modal', async () => {
    signIn(makeUser('root'))
    const feed = { id: 'f1', entityType: 'collection', entityId: 'col1', feedUrl: '/feed/col1' }
    serveCollection(makeCollection({ rssFeed: feed }))
    renderApp('/collection/col1')
    await screen.findByRole('heading', { name: 'My Collection' })
    const user = userEvent.setup()
    await user.click(screen.getAllByRole('button', { name: 'Edit' })[0])
    expect(useUiStore.getState().modals.editCollection?.collection.id).toBe('col1')
    await user.click(screen.getByRole('button', { name: 'Open RSS Feed' }))
    expect(useUiStore.getState().modals.rssFeed?.entity).toEqual({ id: 'col1', name: 'My Collection', type: 'collection', feed })
    expect(useSession.getState().user?.type).toBe('root')
  })

  test('a collection in another library switches to that library', async () => {
    const { library } = useAppHandlers([makeLibrary('lib1'), makeLibrary('lib2')])
    signIn(makeUser('root'))
    serveCollection(makeCollection({ libraryId: 'lib2' }))
    renderApp('/collection/col1')
    await screen.findByRole('heading', { name: 'My Collection' })
    expect(useLibraryStore.getState().currentLibraryId).toBe('lib2')
    expect(library).toHaveBeenCalledWith('lib2')
  })

  test('collection_updated from another library or for another collection is ignored', async () => {
    signIn(makeUser('root'))
    serveCollection(makeCollection())
    renderApp('/collection/col1')
    await screen.findByRole('heading', { name: 'My Collection' })
    const socket = sockets.at(-1)
    // The handler writes the cache synchronously, so the cache is checked right after each event.
    act(() => socket?.trigger('collection_updated', makeCollection({ name: 'Other Library', libraryId: 'lib2' })))
    act(() => socket?.trigger('collection_updated', makeCollection({ id: 'col2', name: 'Other Collection' })))
    expect(queryClient.getQueryData<ExpandedCollection>(collectionKeys.collection('col1'))?.name).toBe('My Collection')
    act(() => socket?.trigger('collection_updated', makeCollection({ name: 'Renamed' })))
    expect(await screen.findByRole('heading', { name: 'Renamed' })).toBeInTheDocument()
  })
})
