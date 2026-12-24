import { useQuery } from '@tanstack/react-query'
import { useParams } from '@tanstack/react-router'
import { useState } from 'react'
import { playlistQuery } from '@/api/playlists'
import { queryClient } from '@/api/query-client'
import type { ExpandedPlaylist, ExpandedPlaylistItem } from '@/api/types/collections'
import type { AuthorRef } from '@/api/types/library-item'
import { PlaylistCover } from '@/components/covers/PlaylistCover'
import { PlaylistItemsTable } from '@/components/tables/PlaylistItemsTable'
import { Btn } from '@/components/ui/Btn'
import { IconBtn } from '@/components/ui/IconBtn'
import { LoadingIndicator } from '@/components/ui/LoadingIndicator'
import { bus } from '@/lib/bus'
import { cn } from '@/lib/cn'
import { api } from '@/lib/http'
import { supplant, useStrings } from '@/lib/i18n'
import { getMediaProgress } from '@/lib/permissions'
import { useSocketEvent } from '@/lib/socket'
import { toast } from '@/lib/toast'
import { useLibraryStore } from '@/stores/library'
import { isMediaStreaming, usePlayerStore, type QueueItem } from '@/stores/player'
import { session } from '@/stores/session'
import { useUiStore } from '@/stores/ui'

const isPlayable = (item: ExpandedPlaylistItem) => {
  const libraryItem = item.libraryItem
  if (libraryItem.isMissing || libraryItem.isInvalid) return false
  if (item.episode) return !!item.episode.audioFile
  return !!(libraryItem.media as { tracks?: unknown[] }).tracks?.length
}

/** Legacy `pages/playlist/_id.vue`. The route loaded the playlist; this reads it from the Query cache. */
export function Page() {
  const { id } = useParams({ from: '/_authed/playlist/$id' })
  const { data } = useQuery({ ...playlistQuery(id), enabled: false })
  return <PlaylistPage key={id} playlistId={id} playlist={data} />
}

function PlaylistPage({ playlistId, playlist }: { playlistId: string; playlist: ExpandedPlaylist | undefined }) {
  const strings = useStrings()
  const streamLibraryItem = usePlayerStore((s) => s.streamLibraryItem)
  const [processingRemove, setProcessingRemove] = useState(false)

  // Legacy read the playlist from `libraries.userPlaylists`, which the layout's playlist_* handlers kept current.
  useSocketEvent('playlist_updated', (updated) => {
    if (updated.id !== playlistId || updated.userId !== session.getState().user?.id || updated.libraryId !== useLibraryStore.getState().currentLibraryId) return
    queryClient.setQueryData<ExpandedPlaylist>(playlistQuery(playlistId).queryKey, updated as unknown as ExpandedPlaylist)
  })

  const playlistItems = playlist?.items || []
  const playlistName = playlist?.name || ''
  const description = playlist?.description || ''
  const playableItems = playlistItems.filter(isPlayable)
  const streaming = usePlayerStore((s) => playableItems.some((i) => isMediaStreaming(s, i.libraryItemId, i.episodeId)))

  const removePlaylist = () => {
    setProcessingRemove(true)
    api
      .delete(`/api/playlists/${playlistId}`)
      .then(() => toast.success(strings.ToastPlaylistRemoveSuccess))
      .catch((error: unknown) => {
        console.error('Failed to remove playlist', error)
        toast.error(strings.ToastRemoveFailed)
      })
      .finally(() => setProcessingRemove(false))
  }

  const removeClick = () => {
    useUiStore.getState().showConfirm({
      message: supplant(strings.MessageConfirmRemovePlaylist, [playlistName]),
      callback: (confirmed) => {
        if (confirmed) removePlaylist()
      },
      type: 'yesNo'
    })
  }

  const clickPlay = () => {
    // Playlist queue starts at the first unfinished item; all finished queues the whole playlist.
    const user = session.getState().user
    const itemsWithProgress = playableItems.map((item) => ({ item, progress: getMediaProgress(user, item.libraryItemId, item.episodeId) }))
    const hasUnfinishedItems = itemsWithProgress.some((i) => !i.progress || !i.progress.isFinished)
    if (!hasUnfinishedItems) console.warn('All items in playlist are finished - starting at first item')
    const queueItems: QueueItem[] = []
    for (const { item: playlistItem, progress } of itemsWithProgress) {
      if (hasUnfinishedItems && progress?.isFinished) continue
      const libraryItem = playlistItem.libraryItem
      const media = libraryItem.media
      if (playlistItem.episode) {
        queueItems.push({ libraryItemId: libraryItem.id, libraryId: libraryItem.libraryId, episodeId: playlistItem.episode.id, title: playlistItem.episode.title, subtitle: media.metadata.title as string, caption: '', duration: playlistItem.episode.duration || null, coverPath: media.coverPath || null })
      } else {
        const authors = (media.metadata as { authors: AuthorRef[] }).authors
        queueItems.push({ libraryItemId: libraryItem.id, libraryId: libraryItem.libraryId, episodeId: null, title: media.metadata.title as string, subtitle: authors.map((au) => au.name).join(', '), caption: '', duration: (media as { duration?: number }).duration || null, coverPath: media.coverPath || null })
      }
    }
    bus.emit('play-item', { libraryItemId: queueItems[0].libraryItemId, episodeId: queueItems[0].episodeId, queueItems })
  }

  return (
    <div id="page-wrapper" className={cn('bg-bg page overflow-hidden', streamLibraryItem && 'streaming')}>
      <div className="w-full h-full overflow-y-auto px-2 py-6 md:p-8">
        <div className="flex flex-col sm:flex-row max-w-6xl mx-auto">
          <div className="w-full flex justify-center md:block sm:w-32 md:w-52" style={{ minWidth: '200px' }}>
            <div className="relative" style={{ height: 'fit-content' }}>
              <PlaylistCover items={playlistItems} width={200} height={200} />
            </div>
          </div>
          <div className="grow px-2 py-6 md:py-0 md:px-10">
            <div className="flex items-end flex-row flex-wrap md:flex-nowrap">
              <h1 className="text-2xl md:text-3xl font-sans w-full md:w-fit mb-4 md:mb-0">{playlistName}</h1>
              <div className="grow" />

              {playableItems.length > 0 && (
                <Btn disabled={streaming} color="bg-success" paddingX={4} small className="flex items-center h-9 mr-2" onClick={clickPlay}>
                  <span className="material-symbols fill text-2xl -ml-2 pr-1 text-white" style={streaming ? { display: 'none' } : undefined}>
                    play_arrow
                  </span>
                  {streaming ? strings.ButtonPlaying : strings.ButtonPlayAll}
                </Btn>
              )}

              <IconBtn icon="edit" className="mx-0.5" ariaLabel={strings.LabelEdit} onClick={() => playlist && useUiStore.getState().openGlobalModal({ kind: 'editPlaylist', playlist })} />

              <IconBtn icon="delete" className="mx-0.5" ariaLabel={strings.ButtonDelete} onClick={removeClick} />
            </div>

            <div className="my-8 max-w-2xl">
              <p className="text-base text-gray-100">{description}</p>
            </div>

            <PlaylistItemsTable items={playlistItems} playlistId={playlistId} />
          </div>
        </div>
      </div>
      <div className="absolute top-0 left-0 w-full h-full z-10 bg-black/40 flex items-center justify-center" style={processingRemove ? undefined : { display: 'none' }}>
        <LoadingIndicator />
      </div>
    </div>
  )
}
