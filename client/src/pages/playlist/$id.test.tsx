import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw/http'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { playlistKeys } from '@/api/playlists'
import { queryClient } from '@/api/query-client'
import type { ExpandedPlaylist } from '@/api/types/collections'
import { bus } from '@/lib/bus'
import { toast } from '@/lib/toast'
import { useLibraryStore } from '@/stores/library'
import { useUiStore } from '@/stores/ui'
import { makeLibrary, makeUser, renderApp, signIn, useAppHandlers } from '@/test/app'
import { makeBook, makePlaylist } from '@/test/collections-fixtures'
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

function servePlaylist(playlist: ExpandedPlaylist) {
  server.use(http.get(apiPath(`/api/playlists/${playlist.id}`), () => HttpResponse.json(playlist)))
}

const rowTitles = () => screen.getAllByTestId('playlist-item-row').map((r) => within(r).getAllByRole('link')[0].textContent)

beforeEach(() => {
  useAppHandlers()
})

describe('playlist page', () => {
  test('shows the playlist and its items', async () => {
    signIn(makeUser('root'))
    servePlaylist(makePlaylist())
    renderApp('/playlist/pl1')
    expect(await screen.findByRole('heading', { name: 'My Playlist' })).toBeInTheDocument()
    expect(screen.getByText('Playlist description')).toBeInTheDocument()
    expect(rowTitles()).toEqual(['Book One', 'Episode One'])
  })

  test('an unknown playlist goes home', async () => {
    signIn(makeUser('root'))
    server.use(http.get(apiPath('/api/playlists/nope'), () => new HttpResponse('Not found', { status: 404 })))
    const { router } = renderApp('/playlist/nope')
    // `/` resolves to the current library's home for a signed-in user.
    await waitFor(() => expect(router.state.location.pathname).toBe('/library/lib1'))
  })

  test('drag reorder sends the PlaylistItemsTable body', async () => {
    signIn(makeUser('root'))
    servePlaylist(makePlaylist())
    let body: unknown
    server.use(
      http.patch(apiPath('/api/playlists/pl1'), async ({ request }) => {
        body = await request.json()
        return HttpResponse.json(makePlaylist())
      })
    )
    renderApp('/playlist/pl1')
    await screen.findByRole('heading', { name: 'My Playlist' })
    act(() => dnd.onDragEnd({ active: { id: 'pod1-e1' }, over: { id: 'b1' } }))
    await waitFor(() =>
      expect(body).toEqual({
        items: [
          { libraryItemId: 'pod1', episodeId: 'e1' },
          { libraryItemId: 'b1', episodeId: null }
        ]
      })
    )
    expect(rowTitles()).toEqual(['Episode One', 'Book One'])
  })

  test('remove item sends DELETE with the episode id when there is one', async () => {
    signIn(makeUser('root'))
    servePlaylist(makePlaylist())
    const paths: string[] = []
    server.use(
      http.delete(apiPath('/api/playlists/pl1/item/*'), ({ request }) => {
        paths.push(new URL(request.url).pathname)
        return HttpResponse.json(makePlaylist())
      })
    )
    renderApp('/playlist/pl1')
    await screen.findByRole('heading', { name: 'My Playlist' })
    const user = userEvent.setup()
    const [bookRow, episodeRow] = screen.getAllByTestId('playlist-item-row')
    await user.click(within(episodeRow).getByRole('button', { name: 'Remove' }))
    await user.click(within(bookRow).getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(paths).toEqual([apiPath('/api/playlists/pl1/item/pod1/e1'), apiPath('/api/playlists/pl1/item/b1')]))
  })

  test('removing the last item toasts that the playlist was removed', async () => {
    signIn(makeUser('root'))
    servePlaylist(makePlaylist())
    server.use(http.delete(apiPath('/api/playlists/pl1/item/b1'), () => HttpResponse.json(makePlaylist({ items: [] }))))
    const success = vi.spyOn(toast, 'success')
    renderApp('/playlist/pl1')
    await screen.findByRole('heading', { name: 'My Playlist' })
    const user = userEvent.setup()
    await user.click(within(screen.getAllByTestId('playlist-item-row')[0]).getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(success).toHaveBeenCalledWith('Playlist removed'))
  })

  test('a user without update permission still removes items but cannot edit them', async () => {
    signIn(makeUser('user', { permissions: { download: true, update: false, delete: false, upload: false, accessAllLibraries: true, accessAllTags: true, accessExplicitContent: true } }))
    servePlaylist(makePlaylist())
    renderApp('/playlist/pl1')
    await screen.findByRole('heading', { name: 'My Playlist' })
    const row = screen.getAllByTestId('playlist-item-row')[0]
    expect(within(row).getByRole('button', { name: 'Remove' })).toBeInTheDocument()
    expect(within(row).queryByRole('button', { name: 'Edit' })).toBeNull()
  })

  test('play all emits play-item with the legacy queue (book and episode items)', async () => {
    signIn(makeUser('root'))
    servePlaylist(makePlaylist())
    const play = vi.fn()
    const off = bus.on('play-item', play)
    renderApp('/playlist/pl1')
    await screen.findByRole('heading', { name: 'My Playlist' })
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: /Play All/ }))
    expect(play).toHaveBeenCalledWith({
      libraryItemId: 'b1',
      episodeId: null,
      queueItems: [
        { libraryItemId: 'b1', libraryId: 'lib1', episodeId: null, title: 'Book One', subtitle: 'Author A', caption: '', duration: 3600, coverPath: '/covers/b1.jpg' },
        { libraryItemId: 'pod1', libraryId: 'lib1', episodeId: 'e1', title: 'Episode One', subtitle: 'Pod', caption: '', duration: 120, coverPath: null }
      ]
    })
    off()
  })

  test('play all skips finished items', async () => {
    signIn(makeUser('root', { mediaProgress: [{ id: 'p1', libraryItemId: 'b1', episodeId: null, isFinished: true } as never] }))
    servePlaylist(
      makePlaylist({
        items: [
          { libraryItemId: 'b1', episodeId: null, libraryItem: makeBook('b1', 'Book One') },
          { libraryItemId: 'b2', episodeId: null, libraryItem: makeBook('b2', 'Book Two') }
        ]
      })
    )
    const play = vi.fn()
    const off = bus.on('play-item', play)
    renderApp('/playlist/pl1')
    await screen.findByRole('heading', { name: 'My Playlist' })
    await userEvent.setup().click(screen.getByRole('button', { name: /Play All/ }))
    expect(play.mock.calls[0][0].queueItems.map((q: { libraryItemId: string }) => q.libraryItemId)).toEqual(['b2'])
    off()
  })

  test('delete asks to confirm, sends DELETE, and playlist_removed goes to the playlists shelf', async () => {
    signIn(makeUser('root'))
    servePlaylist(makePlaylist())
    const deleted = vi.fn()
    server.use(
      http.delete(apiPath('/api/playlists/pl1'), () => {
        deleted()
        return HttpResponse.json({})
      })
    )
    const { router } = renderApp('/playlist/pl1')
    await screen.findByRole('heading', { name: 'My Playlist' })
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Delete' }))
    const options = useUiStore.getState().confirm
    expect(options?.message).toBe('Are you sure you want to remove your playlist "My Playlist"?')
    act(() => options?.callback(true))
    await waitFor(() => expect(deleted).toHaveBeenCalled())
    sockets.at(-1)?.trigger('playlist_removed', makePlaylist())
    await waitFor(() => expect(router.state.location.pathname).toBe('/library/lib1/bookshelf/playlists'))
  })

  test('the edit button opens the playlist edit modal; playlist_updated updates the page', async () => {
    signIn(makeUser('root'))
    servePlaylist(makePlaylist())
    renderApp('/playlist/pl1')
    await screen.findByRole('heading', { name: 'My Playlist' })
    await userEvent.setup().click(screen.getAllByRole('button', { name: 'Edit' })[0])
    expect(useUiStore.getState().modals.editPlaylist?.playlist.id).toBe('pl1')
    sockets.at(-1)?.trigger('playlist_updated', makePlaylist({ name: 'Renamed' }))
    expect(await screen.findByRole('heading', { name: 'Renamed' })).toBeInTheDocument()
  })

  test('a playlist in another library switches to that library', async () => {
    const { library } = useAppHandlers([makeLibrary('lib1'), makeLibrary('lib2')])
    signIn(makeUser('root'))
    servePlaylist(makePlaylist({ libraryId: 'lib2' }))
    renderApp('/playlist/pl1')
    await screen.findByRole('heading', { name: 'My Playlist' })
    expect(useLibraryStore.getState().currentLibraryId).toBe('lib2')
    expect(library).toHaveBeenCalledWith('lib2')
  })

  test('playlist_updated for another user, library or playlist is ignored', async () => {
    signIn(makeUser('root'))
    servePlaylist(makePlaylist())
    renderApp('/playlist/pl1')
    await screen.findByRole('heading', { name: 'My Playlist' })
    const socket = sockets.at(-1)
    // The handler writes the cache synchronously, so the cache is checked right after each event.
    act(() => socket?.trigger('playlist_updated', makePlaylist({ name: 'Other User', userId: 'user-id' })))
    act(() => socket?.trigger('playlist_updated', makePlaylist({ name: 'Other Library', libraryId: 'lib2' })))
    act(() => socket?.trigger('playlist_updated', makePlaylist({ id: 'pl2', name: 'Other Playlist' })))
    expect(queryClient.getQueryData<ExpandedPlaylist>(playlistKeys.playlist('pl1'))?.name).toBe('My Playlist')
    act(() => socket?.trigger('playlist_updated', makePlaylist({ name: 'Renamed' })))
    expect(await screen.findByRole('heading', { name: 'Renamed' })).toBeInTheDocument()
  })
})
