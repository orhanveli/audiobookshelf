import { useRouter } from '@tanstack/react-router'
import { useEffect, useRef } from 'react'
import { setLibraryItemInCache } from '@/api/items'
import { qk } from '@/api/keys'
import { addUpdateLibrary, ensureLibrary, updateFilterDataWithItem } from '@/api/libraries'
import { queryClient } from '@/api/query-client'
import { addUpdateTask, setEmbedQueued } from '@/api/tasks'
import type { Library, LibraryWithFilterData } from '@/api/types/library'
import type { LibraryItem } from '@/api/types/library-item'
import type { Collection, Playlist } from '@/api/types/misc'
import { useLibraryStore } from '@/stores/library'
import { isMediaStreaming, usePlayerStore } from '@/stores/player'
import { usePresence } from '@/stores/presence'
import { session, useSession } from '@/stores/session'
import { useTaskProgress } from '@/stores/task-progress'
import { useUiStore } from '@/stores/ui'
import { browser } from './browser'
import { bus } from './bus'
import { getString } from './i18n'
import { canAccessLibrary } from './permissions'
import { useSocket, useSocketEvent } from './socket'
import type { ServerToClientEvents } from './socket-events'
import { toast } from './toast'

const SOCKET_TOAST_ID = 'socket-connection'

/** Replaces by id or appends, in a cached list only (an uncached list stays unloaded). */
function upsert<T extends { id: string }>(list: T[] | undefined, value: T): T[] | undefined {
  if (!list) return list
  return list.some((v) => v.id === value.id) ? list.map((v) => (v.id === value.id ? value : v)) : [...list, value]
}

/** Legacy `libraries/getNextAccessibleLibrary`: the first library by display order the user can open. */
function nextAccessibleLibrary(libraries: Library[]): Library | null {
  const user = session.getState().user
  const sorted = [...libraries].sort((a, b) => a.displayOrder - b.displayOrder)
  return sorted.find((lib) => canAccessLibrary(user, lib.id)) ?? null
}

/** Legacy `setSelectedLibraryItem` / `setSelectedEpisode` for an updated item: the open edit, episode and reader slots. */
function updateOpenItem(item: LibraryItem): void {
  const ui = useUiStore.getState()
  const { editItem, editEpisode, viewEpisode } = ui.modals
  if (editItem?.libraryItem.id === item.id) ui.openGlobalModal({ ...editItem, libraryItem: item })
  for (const slot of [editEpisode, viewEpisode]) {
    if (slot?.libraryItem.id !== item.id || item.mediaType !== 'podcast') continue
    const episode = item.media.episodes?.find((ep) => ep.id === slot.episode.id)
    if (episode) ui.openGlobalModal({ ...slot, libraryItem: item, episode })
  }
  if (ui.reader?.libraryItem.id === item.id) useUiStore.setState({ reader: { ...ui.reader, libraryItem: item } })
}

/**
 * Every global socket listener of legacy `layouts/default.vue` (mounted once, in DefaultLayout under SocketProvider).
 * Server data goes to the Query cache, browser state to the stores, player commands to the bus.
 */
export function useGlobalSocketHandlers(): void {
  const router = useRouter()
  const { socket } = useSocket()
  const pathname = () => router.state.location.pathname
  const currentLibraryId = () => useLibraryStore.getState().currentLibraryId
  // Legacy `multiSessionOtherSessionId` / `multiSessionCurrentSessionId` (the multiple-sessions warning toast).
  const multiSession = useRef<{ other: string | null; current: string | null }>({ other: null, current: null })

  // Connection toasts (legacy `updateSocketConnectionToast`): none on the first connect, bottom-center, one toast updated in place.
  useEffect(() => {
    if (!socket) return
    let isFirstConnection = true
    let toastShowing = false
    const show = (content: string, type: 'success' | 'error', timeout: number | false) => {
      toastShowing = true
      toast.update(SOCKET_TOAST_ID, { content, type, timeout, closeButton: false, position: 'bottom-center', closeOnClick: timeout !== false, onClose: () => (toastShowing = false) })
    }
    const onConnect = () => {
      if (!isFirstConnection || toastShowing) show(getString('ToastSocketConnected'), 'success', 5000)
      isFirstConnection = false
    }
    const onConnectError = () => {
      console.error('[SOCKET] connect error')
      show(getString('ToastSocketFailedToConnect'), 'error', false)
    }
    const onDisconnect = () => show(getString('ToastSocketDisconnected'), 'error', false)
    socket.on('connect', onConnect)
    socket.on('connect_error', onConnectError)
    socket.on('disconnect', onDisconnect)
    return () => {
      socket.off('connect', onConnect)
      socket.off('connect_error', onConnectError)
      socket.off('disconnect', onDisconnect)
    }
  }, [socket])

  // Legacy read `errorMessage`, which the server never sends (it sends `error`): the toast says "undefined" (ledger).
  useSocketEvent('stream_error', (payload) => {
    toast.error(`Stream Failed: ${(payload as { errorMessage?: string }).errorMessage}`)
  })

  const libraryChanged: ServerToClientEvents['library_updated'] = (library) => addUpdateLibrary(library)
  useSocketEvent('library_added', libraryChanged)
  useSocketEvent('library_updated', libraryChanged)
  useSocketEvent('library_removed', async (library) => {
    const remaining = (queryClient.getQueryData<Library[]>(qk.libraries()) ?? []).filter((l) => l.id !== library.id)
    queryClient.setQueryData<Library[]>(qk.libraries(), (old) => old?.filter((l) => l.id !== library.id))
    const currLibraryId = currentLibraryId()
    if (currLibraryId !== library.id) return
    const nextLibrary = nextAccessibleLibrary(remaining)
    if (!nextLibrary) {
      console.error('User has no more accessible libraries')
      useLibraryStore.getState().setCurrentLibraryId(null)
      return
    }
    await ensureLibrary(nextLibrary.id)
    const path = pathname()
    if (path.startsWith('/config')) return
    if (path.startsWith('/library')) await router.navigate({ to: path.replace(currLibraryId, nextLibrary.id) })
    else await router.navigate({ to: `/library/${nextLibrary.id}` })
  })

  const itemAdded = (item: LibraryItem) => updateFilterDataWithItem(currentLibraryId(), item)
  const itemUpdated = (item: LibraryItem) => {
    updateOpenItem(item)
    if (usePlayerStore.getState().streamLibraryItem?.id === item.id) usePlayerStore.getState().updateStreamLibraryItem(item)
    setLibraryItemInCache(item)
    updateFilterDataWithItem(currentLibraryId(), item)
  }
  useSocketEvent('item_added', itemAdded)
  useSocketEvent('items_added', (items) => items.forEach(itemAdded))
  useSocketEvent('item_updated', itemUpdated)
  useSocketEvent('items_updated', (items) => items.forEach(itemUpdated))
  useSocketEvent('item_removed', (item) => {
    if (new RegExp(`^/item/${item.id}(/|$)`).test(pathname())) void router.navigate({ to: `/library/${currentLibraryId()}`, replace: true })
  })

  useSocketEvent('track_started', ({ libraryItemId, ino }) => useTaskProgress.getState().updateAudioFilesEncoding({ libraryItemId, ino, progress: '0%' }))
  useSocketEvent('track_progress', ({ libraryItemId, ino, progress }) => useTaskProgress.getState().updateAudioFilesEncoding({ libraryItemId, ino, progress: `${Math.round(progress)}%` }))
  useSocketEvent('track_finished', ({ libraryItemId, ino }) => {
    useTaskProgress.getState().updateAudioFilesEncoding({ libraryItemId, ino, progress: '100%' })
    useTaskProgress.getState().updateAudioFilesFinished({ libraryItemId, ino, finished: true })
  })
  useSocketEvent('task_started', addUpdateTask)
  useSocketEvent('task_finished', addUpdateTask)
  useSocketEvent('task_progress', ({ libraryItemId, progress }) => useTaskProgress.getState().updateTaskProgress({ libraryItemId, progress: `${Math.round(progress)}%` }))
  useSocketEvent('metadata_embed_queue_update', ({ libraryItemId, queued }) => setEmbedQueued(libraryItemId, queued))

  useSocketEvent('user_updated', (user) => {
    if (session.getState().user?.id === user.id) session.getState().setUser(user)
  })
  useSocketEvent('user_online', (user) => usePresence.getState().updateUserOnline(user))
  useSocketEvent('user_offline', (user) => usePresence.getState().removeUserOnline(user))
  useSocketEvent('user_stream_update', (user) => usePresence.getState().updateUserOnline(user))
  useSocketEvent('user_session_closed', (sessionId) => {
    const ms = multiSession.current
    if (sessionId === ms.other || sessionId === ms.current) {
      multiSession.current = { other: null, current: null }
      toast.dismiss('multiple-sessions')
    }
    bus.emit('user-session-closed', sessionId)
  })
  useSocketEvent('user_item_progress_updated', (payload) => {
    session.getState().updateMediaProgress(payload.id, payload.data)
    const data = payload.data
    if (!data) return
    const player = usePlayerStore.getState()
    if (!isMediaStreaming(player, data.libraryItemId, data.episodeId) || player.playbackSessionId === payload.sessionId) return
    multiSession.current = { other: payload.sessionId, current: player.playbackSessionId }
    console.log(`Media progress was updated from another session (${payload.sessionId}) for currently open media. Device description=${payload.deviceDescription}. Current session id=${player.playbackSessionId}`)
    if (player.isPlaying) toast.update('multiple-sessions', { content: `Another session is open for this item on device ${payload.deviceDescription}`, timeout: 20000, type: 'warning' })
    else bus.emit('playback-time-update', data.currentTime)
  })

  const collectionChanged = (collection: Collection) => {
    if (currentLibraryId() !== collection.libraryId) return
    queryClient.setQueryData<Collection[]>(qk.libraryCollections(collection.libraryId), (old) => upsert(old, collection))
  }
  useSocketEvent('collection_added', collectionChanged)
  useSocketEvent('collection_updated', collectionChanged)
  useSocketEvent('collection_removed', (collection) => {
    const libraryId = currentLibraryId()
    if (libraryId !== collection.libraryId) return
    if (new RegExp(`^/collection/${collection.id}(/|$)`).test(pathname())) void router.navigate({ to: `/library/${libraryId}/bookshelf/collections`, replace: true })
    queryClient.setQueryData<Collection[]>(qk.libraryCollections(libraryId), (old) => old?.filter((c) => c.id !== collection.id))
  })

  useSocketEvent('series_removed', ({ id, libraryId }) => {
    if (currentLibraryId() !== libraryId) return
    queryClient.setQueryData<LibraryWithFilterData>(qk.library(libraryId), (old) => (old?.filterdata ? { ...old, filterdata: { ...old.filterdata, series: old.filterdata.series.filter((se) => se.id !== id) } } : old))
  })

  const isMyPlaylistHere = (playlist: Playlist) => playlist.userId === session.getState().user?.id && currentLibraryId() === playlist.libraryId
  const setNumUserPlaylists = (libraryId: string, next: (n: number) => number) => queryClient.setQueryData<LibraryWithFilterData>(qk.library(libraryId), (old) => (old ? { ...old, numUserPlaylists: next(old.numUserPlaylists) } : old))
  // Legacy `libraries.userPlaylists` stood in for the list when nothing loaded it: an always-present array, emptied when the
  // library changed. The Query list stays unloaded (a partial list would look complete), so the ids seen are kept here.
  const seenPlaylists = useRef<{ libraryId: string | null; ids: Set<string> }>({ libraryId: null, ids: new Set() })
  const seenPlaylistIds = (libraryId: string) => {
    if (seenPlaylists.current.libraryId !== libraryId) seenPlaylists.current = { libraryId, ids: new Set() }
    return seenPlaylists.current.ids
  }
  const playlistChanged = (playlist: Playlist) => {
    if (!isMyPlaylistHere(playlist)) return
    const key = qk.libraryPlaylists(playlist.libraryId)
    const cached = queryClient.getQueryData<Playlist[]>(key)
    let known: boolean
    if (cached) {
      known = cached.some((p) => p.id === playlist.id)
      queryClient.setQueryData<Playlist[]>(key, upsert(cached, playlist))
    } else {
      const ids = seenPlaylistIds(playlist.libraryId)
      known = ids.has(playlist.id)
      ids.add(playlist.id)
    }
    if (!known) setNumUserPlaylists(playlist.libraryId, (n) => n + 1)
  }
  useSocketEvent('playlist_added', playlistChanged)
  useSocketEvent('playlist_updated', playlistChanged)
  useSocketEvent('playlist_removed', (playlist) => {
    if (!isMyPlaylistHere(playlist)) return
    if (new RegExp(`^/playlist/${playlist.id}(/|$)`).test(pathname())) void router.navigate({ to: `/library/${playlist.libraryId}/bookshelf/playlists`, replace: true })
    const key = qk.libraryPlaylists(playlist.libraryId)
    const cached = queryClient.getQueryData<Playlist[]>(key)
    let remaining: number
    if (cached) {
      const next = cached.filter((p) => p.id !== playlist.id)
      queryClient.setQueryData<Playlist[]>(key, next)
      remaining = next.length
    } else {
      const ids = seenPlaylistIds(playlist.libraryId)
      ids.delete(playlist.id)
      remaining = ids.size
    }
    // Legacy set the count to the length of its list, not the server's count (ledger).
    setNumUserPlaylists(playlist.libraryId, () => remaining)
  })

  useSocketEvent('ereader-devices-updated', (data) => {
    if (data?.ereaderDevices) useSession.setState({ ereaderDevices: data.ereaderDevices })
  })
  useSocketEvent('backup_applied', () => browser.reload())
  useSocketEvent('batch_quickmatch_complete', (result) => {
    let message = 'Batch quick match complete!\n' + result.updates + ' Updated'
    if (result.unmatched && result.unmatched > 0) message += '\n' + result.unmatched + ' with no matches'
    if (result.success) toast.success(message)
    else toast.info(message)
  })
  useSocketEvent('admin_message', (message) => toast.info(message))
  const providersChanged: ServerToClientEvents['custom_metadata_provider_added'] = (provider) => {
    if (provider?.id) void queryClient.invalidateQueries({ queryKey: qk.searchProviders() })
  }
  useSocketEvent('custom_metadata_provider_added', providersChanged)
  useSocketEvent('custom_metadata_provider_removed', providersChanged)
}
