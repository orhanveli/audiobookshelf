import { useState } from 'react'
import { useBookCoverAspectRatio } from '@/api/libraries'
import type { ExpandedPlaylistItem } from '@/api/types/collections'
import { elapsedPrettyExtended } from '@/lib/format'
import { api } from '@/lib/http'
import { useStrings } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { useUiStore } from '@/stores/ui'
import { SortableRows } from './library/SortableRows'
import { ItemTableRow } from './playlist/ItemTableRow'
import './PlaylistItemsTable.css'

type Row = ExpandedPlaylistItem & { id: string }
const withIds = (items: ExpandedPlaylistItem[]): Row[] => items.map((i) => ({ ...i, id: i.episodeId ? `${i.libraryItemId}-${i.episodeId}` : i.libraryItemId }))

/** Legacy `tables/PlaylistItemsTable.vue`: the playlist's items, drag to reorder. */
export function PlaylistItemsTable({ playlistId, items }: { playlistId: string; items: ExpandedPlaylistItem[] }) {
  const strings = useStrings()
  const bookCoverAspectRatio = useBookCoverAspectRatio()
  const [drag, setDrag] = useState(false)
  // Legacy `itemsCopy`, re-initialised whenever the items prop changes.
  const [itemsCopy, setItemsCopy] = useState(() => withIds(items))
  const [prevItems, setPrevItems] = useState(items)
  if (prevItems !== items) {
    setPrevItems(items)
    setItemsCopy(withIds(items))
  }

  const totalDuration = items.reduce((total, item) => total + ((item.episode ? item.episode.duration : (item.libraryItem.media as { duration?: number }).duration) as number), 0)

  const editItem = (playlistItem: ExpandedPlaylistItem) => {
    const ui = useUiStore.getState()
    if (playlistItem.episode) {
      ui.setEpisodeTableEpisodeIds(items.map((pi) => pi.episodeId as string))
      ui.openGlobalModal({ kind: 'editEpisode', libraryItem: playlistItem.libraryItem, episode: playlistItem.episode })
    } else {
      ui.setBookshelfBookIds(items.map((i) => i.libraryItemId))
      ui.openGlobalModal({ kind: 'editItem', libraryItem: playlistItem.libraryItem, tab: 'details' })
    }
  }

  const reorder = (next: Row[]) => {
    setItemsCopy(next)
    api
      .patch(`/api/playlists/${playlistId}`, { items: next.map((i) => ({ libraryItemId: i.libraryItemId, episodeId: i.episodeId })) })
      .then((playlist) => console.log('Playlist updated', playlist))
      .catch((error: unknown) => {
        console.error('Failed to update playlist', error)
        toast.error(strings.ToastFailedToUpdate)
      })
  }

  return (
    <div className="w-full bg-primary/40">
      <div className="w-full h-14 flex items-center px-4 md:px-6 py-2 bg-primary">
        <p className="pr-4">{strings.HeaderPlaylistItems}</p>
        <div className="w-6 h-6 md:w-7 md:h-7 bg-white/10 rounded-full flex items-center justify-center">
          <span className="text-xs md:text-sm font-mono leading-none">{items.length}</span>
        </div>
        <div className="grow" />
        {!!totalDuration && <p className="text-sm text-gray-200">{elapsedPrettyExtended(totalDuration)}</p>}
      </div>
      <SortableRows items={itemsCopy} onReorder={reorder} onDragStart={() => setDrag(true)} onDragEnd={() => setDrag(false)} renderItem={(item, { handle }) => <ItemTableRow playlistId={playlistId} item={item} isDragging={drag} bookCoverAspectRatio={bookCoverAspectRatio} handle={handle} onEdit={editItem} />} />
    </div>
  )
}
