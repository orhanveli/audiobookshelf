import { waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { beforeEach, expect, test, vi } from 'vitest'
import { qk } from '@/api/keys'
import { queryClient } from '@/api/query-client'
import type { Library, LibraryWithFilterData } from '@/api/types/library'
import type { LibraryItem } from '@/api/types/library-item'
import type { Task } from '@/api/types/misc'
import { routerBasePath } from '@/config'
import { useLibraryStore } from '@/stores/library'
import { usePlayerStore } from '@/stores/player'
import { useSession } from '@/stores/session'
import { useTaskProgress } from '@/stores/task-progress'
import { makeLibrary, makeUser, renderApp, signIn, useAppHandlers } from '@/test/app'
import { fakeSocketModule, sockets } from '@/test/fake-socket'
import { server } from '@/test/msw'
import { browser } from './browser'
import { bus } from './bus'
import { refreshAccessToken } from './http'

vi.mock('socket.io-client', () => fakeSocketModule())

// Podcast libraries: the mounted podcast page sends book libraries to the library home (Task 11).
const lib1 = makeLibrary('lib1', { displayOrder: 1, mediaType: 'podcast' })
const lib2 = makeLibrary('lib2', { displayOrder: 2, mediaType: 'podcast' })

async function mountApp(path = '/library/lib1/podcast/latest', libraries: Library[] = [lib1, lib2]) {
  sockets.length = 0
  useAppHandlers(libraries)
  server.use(http.get(routerBasePath + '/api/libraries/:id/recent-episodes', () => HttpResponse.json({ episodes: [], limit: 50, page: 0 })))
  signIn()
  const app = renderApp(path)
  // Not a page element: pages stop being stubs as their tasks land
  await waitFor(() => expect(app.getByRole('toolbar', { name: 'Appbar' })).toBeInTheDocument())
  await waitFor(() => expect(app.router.state.status).toBe('idle'))
  await waitFor(() => expect(queryClient.getQueryData(qk.libraries())).toBeDefined())
  const socket = sockets.at(-1)!
  socket.trigger('connect')
  return { ...app, socket }
}

const item = (id: string, title: string) => ({ id, libraryId: 'lib1', mediaType: 'book', media: { metadata: { title, authors: [], series: [], genres: [], narrators: [] }, tags: [] } }) as unknown as LibraryItem

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

test('library_updated replaces the library in the cached list', async () => {
  const { socket } = await mountApp()
  socket.trigger('library_updated', { ...lib2, name: 'Renamed' })
  expect(queryClient.getQueryData<Library[]>(qk.libraries())?.map((l) => l.name)).toEqual(['Library lib1', 'Renamed'])
})

test('library_removed of the current library moves to the next accessible one', async () => {
  const { socket, router } = await mountApp()
  socket.trigger('library_removed', lib1)
  await waitFor(() => expect(router.state.location.pathname).toBe('/library/lib2/podcast/latest'))
  // The new route's ensureLibrary must finish before the test ends (clearing the cache would cancel it).
  await waitFor(() => expect(router.state.status).toBe('idle'))
  expect(useLibraryStore.getState().currentLibraryId).toBe('lib2')
  expect(queryClient.getQueryData<Library[]>(qk.libraries())?.map((l) => l.id)).toEqual(['lib2'])
})

test('item_updated updates every cached variant of the item, the stream item and the filter data', async () => {
  const { socket } = await mountApp()
  queryClient.setQueryData(qk.item('li1'), item('li1', 'Old'))
  queryClient.setQueryData(qk.item('li1', { expanded: 1, include: 'downloads,rssfeed,share' }), item('li1', 'Old'))
  usePlayerStore.setState({ streamLibraryItem: item('li1', 'Old') })

  const updated = { ...item('li1', 'New'), media: { ...item('li1', 'New').media, metadata: { ...item('li1', 'New').media.metadata, genres: ['Mystery'] } } } as LibraryItem
  socket.trigger('item_updated', updated)

  expect(queryClient.getQueryData<LibraryItem>(qk.item('li1'))?.media.metadata.title).toBe('New')
  expect(queryClient.getQueryData<LibraryItem>(qk.item('li1', { expanded: 1, include: 'downloads,rssfeed,share' }))?.media.metadata.title).toBe('New')
  expect(usePlayerStore.getState().streamLibraryItem?.media.metadata.title).toBe('New')
  expect(queryClient.getQueryData<LibraryWithFilterData>(qk.library('lib1'))?.filterdata.genres).toEqual(['Mystery'])
})

test('item_removed while on that item page goes to the current library', async () => {
  const { socket, router } = await mountApp('/item/li1')
  socket.trigger('item_removed', item('li1', 'x'))
  await waitFor(() => expect(router.state.location.pathname).toBe('/library/lib1'))
  await waitFor(() => expect(router.state.status).toBe('idle'))
})

test('user_updated for another user is ignored; for the current user it replaces the user', async () => {
  const { socket } = await mountApp()
  const me = useSession.getState().user!
  socket.trigger('user_updated', makeUser('user', { id: 'someone-else', username: 'other' }))
  expect(useSession.getState().user).toBe(me)
  socket.trigger('user_updated', { ...me, username: 'renamed' })
  expect(useSession.getState().user?.username).toBe('renamed')
})

test('user_item_progress_updated updates the user media progress', async () => {
  const { socket } = await mountApp()
  const progress = { id: 'p1', libraryItemId: 'li1', episodeId: null, currentTime: 42, isFinished: false }
  socket.trigger('user_item_progress_updated', { id: 'p1', sessionId: 's1', deviceDescription: 'Phone', data: progress })
  expect(useSession.getState().user?.mediaProgress).toEqual([progress])
})

test('progress from another session for the paused stream seeks the player', async () => {
  const { socket } = await mountApp()
  usePlayerStore.setState({ streamLibraryItem: item('li1', 'x'), playbackSessionId: 'mine', isPlaying: false })
  const seek = vi.fn()
  const off = bus.on('playback-time-update', seek)
  socket.trigger('user_item_progress_updated', { id: 'p1', sessionId: 'other', deviceDescription: 'Phone', data: { id: 'p1', libraryItemId: 'li1', episodeId: null, currentTime: 99 } })
  expect(seek).toHaveBeenCalledWith(99)
  off()
})

test('task_started adds the task; track_progress updates the encode progress', async () => {
  const { socket } = await mountApp()
  await waitFor(() => expect(queryClient.getQueryData(qk.tasks())).toBeDefined())
  const task = { id: 't1', action: 'encode-m4b', data: { libraryItemId: 'li1' }, isFinished: false } as Task
  socket.trigger('task_started', task)
  expect(queryClient.getQueryData<{ tasks: Task[] }>(qk.tasks())?.tasks).toEqual([task])
  socket.trigger('track_progress', { libraryItemId: 'li1', ino: '7', progress: 41.6 })
  expect(useTaskProgress.getState().audioFilesEncoding).toEqual({ li1: { '7': '42%' } })
})

test('backup_applied reloads the page', async () => {
  const reload = vi.spyOn(browser, 'reload').mockImplementation(() => {})
  const { socket } = await mountApp()
  socket.trigger('backup_applied')
  expect(reload).toHaveBeenCalledTimes(1)
})

test('custom_metadata_provider_added invalidates the search providers', async () => {
  const { socket } = await mountApp()
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
  socket.trigger('custom_metadata_provider_added', { id: 'cp1', name: 'x', mediaType: 'book' })
  expect(invalidate).toHaveBeenCalledWith({ queryKey: qk.searchProviders() })
})

test('after refreshAccessToken() a connected but unauthenticated socket sends auth again (Review Focus 1)', async () => {
  const { socket } = await mountApp()
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
  socket.trigger('auth_failed', { message: 'expired' })
  expect(consoleError).toHaveBeenCalledWith('[SOCKET] auth failed', 'expired')
  socket.emit.mockClear()
  server.use(http.post(routerBasePath + '/auth/refresh', () => HttpResponse.json({ user: { accessToken: 'fresh' } })))

  await refreshAccessToken()

  await waitFor(() => expect(socket.emit).toHaveBeenCalledWith('auth', 'fresh'))
  expect(socket.emit).toHaveBeenCalledTimes(1)
})

test('playlist counts follow legacy when the playlist list was never loaded', async () => {
  const { socket } = await mountApp()
  queryClient.setQueryData<LibraryWithFilterData>(qk.library('lib1'), (old) => (old ? { ...old, numUserPlaylists: 0 } : old))
  const userId = useSession.getState().user!.id
  const playlist = (id: string) => ({ id, libraryId: 'lib1', userId, name: id, description: null, coverPath: null, items: [], lastUpdate: 0, createdAt: 0 })
  const count = () => queryClient.getQueryData<LibraryWithFilterData>(qk.library('lib1'))?.numUserPlaylists

  socket.trigger('playlist_added', playlist('pl1'))
  socket.trigger('playlist_added', playlist('pl2'))
  expect(count()).toBe(2)
  socket.trigger('playlist_updated', playlist('pl1'))
  expect(count()).toBe(2)
  socket.trigger('playlist_removed', playlist('pl2'))
  expect(count()).toBe(1)
  expect(queryClient.getQueryData(qk.libraryPlaylists('lib1'))).toBeUndefined()
})
