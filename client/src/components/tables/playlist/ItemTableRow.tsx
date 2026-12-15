import { Link } from '@tanstack/react-router'
import { Fragment, useState } from 'react'
import type { ExpandedPlaylistItem } from '@/api/types/collections'
import type { AuthorRef } from '@/api/types/library-item'
import { BookCover } from '@/components/covers/BookCover'
import { IconBtn } from '@/components/ui/IconBtn'
import { ReadIconBtn } from '@/components/ui/ReadIconBtn'
import { Tooltip } from '@/components/ui/Tooltip'
import { bus } from '@/lib/bus'
import { cn } from '@/lib/cn'
import { elapsedPretty } from '@/lib/format'
import { api } from '@/lib/http'
import { useStrings } from '@/lib/i18n'
import { getMediaProgress, userCan } from '@/lib/permissions'
import { toast } from '@/lib/toast'
import { useWindowSize } from '@/lib/use-window-size'
import { isMediaStreaming, usePlayerStore } from '@/stores/player'
import { useSession } from '@/stores/session'
import type { HandleProps } from '../library/SortableRows'

export interface ItemTableRowProps {
  playlistId: string
  item: ExpandedPlaylistItem
  isDragging: boolean
  bookCoverAspectRatio: number
  handle: HandleProps
  onEdit: (item: ExpandedPlaylistItem) => void
}

/** Legacy `tables/playlist/ItemTableRow.vue`. */
export function ItemTableRow({ playlistId, item, isDragging, bookCoverAspectRatio, handle, onEdit }: ItemTableRowProps) {
  const strings = useStrings()
  const user = useSession((s) => s.user)
  const { isMobile } = useWindowSize()
  const libraryItem = item.libraryItem
  const episode = item.episode
  const episodeId = episode ? episode.id : null
  const isStreaming = usePlayerStore((s) => isMediaStreaming(s, libraryItem.id, episodeId))
  const [isHovering, setIsHovering] = useState(false)
  const [isProcessingReadUpdate, setIsProcessingReadUpdate] = useState(false)
  const [wasDragging, setWasDragging] = useState(isDragging)
  if (wasDragging !== isDragging) {
    setWasDragging(isDragging)
    if (isDragging) setIsHovering(false)
  }

  const media = libraryItem.media
  const mediaMetadata = media.metadata
  const tracks = episode || libraryItem.mediaType !== 'book' ? [] : ((media as { tracks?: unknown[] }).tracks ?? [])
  const itemTitle = episode ? episode.title : mediaMetadata.title || ''
  const bookAuthors: AuthorRef[] = episode ? [] : ((mediaMetadata as { authors?: AuthorRef[] }).authors ?? [])
  const mediaDuration = (media as { duration?: number }).duration
  const itemDuration = elapsedPretty((episode ? episode.duration : mediaDuration) as number)
  const showPlayBtn = !libraryItem.isMissing && !libraryItem.isInvalid && !isStreaming && (!!tracks.length || !!episode)
  const userIsFinished = !!getMediaProgress(user, libraryItem.id, episodeId)?.isFinished
  const userCanUpdate = userCan(user, 'update')
  const coverSize = isMobile ? 30 : 50
  const coverWidth = bookCoverAspectRatio === 1 ? coverSize * 1.6 : coverSize
  const translateDistance = userCanUpdate ? '-translate-x-24' : '-translate-x-12'

  const playClick = () => {
    const subtitle = episode ? mediaMetadata.title || '' : bookAuthors.map((au) => au.name).join(', ')
    bus.emit('play-item', {
      libraryItemId: libraryItem.id,
      episodeId,
      queueItems: [{ libraryItemId: libraryItem.id, libraryId: libraryItem.libraryId, episodeId, title: itemTitle, subtitle, caption: '', duration: mediaDuration || null, coverPath: media.coverPath || null }]
    })
  }

  const toggleFinished = () => {
    const isFinished = !userIsFinished
    setIsProcessingReadUpdate(true)
    let routepath = `/api/me/progress/${libraryItem.id}`
    if (episodeId) routepath += `/${episodeId}`
    api
      .patch(routepath, { isFinished })
      .then(() => setIsProcessingReadUpdate(false))
      .catch((error: unknown) => {
        console.error('Failed', error)
        setIsProcessingReadUpdate(false)
        toast.error(isFinished ? strings.ToastItemMarkedAsFinishedFailed : strings.ToastItemMarkedAsNotFinishedFailed)
      })
  }

  const removeClick = () => {
    let routepath = `/api/playlists/${playlistId}/item/${libraryItem.id}`
    if (episodeId) routepath += `/${episodeId}`
    api
      .delete<{ items: unknown[] }>(routepath)
      .then((updatedPlaylist) => {
        if (!updatedPlaylist.items.length) {
          console.log(`All items removed so playlist was removed`, updatedPlaylist)
          toast.success(strings.ToastPlaylistRemoveSuccess)
        } else {
          console.log(`Item removed from playlist`, updatedPlaylist)
        }
      })
      .catch((error: unknown) => {
        console.error('Failed to remove item from playlist', error)
        toast.error(strings.ToastFailedToUpdate)
      })
  }

  const coverBox = { width: coverWidth + 'px', minWidth: coverWidth + 'px', maxWidth: coverWidth + 'px' }
  return (
    <div data-testid="playlist-item-row" className={cn('w-full px-1 md:px-2 py-2 overflow-hidden relative', isHovering && 'bg-white/5', !isDragging && 'playlist-item-item')} onMouseOver={() => !isDragging && setIsHovering(true)} onMouseLeave={() => setIsHovering(false)}>
      <div className="flex h-16 md:h-20">
        <div className="w-10 min-w-10 md:w-16 md:max-w-16 h-full">
          <div className="flex h-full items-center justify-center">
            <span className="material-symbols drag-handle text-lg md:text-xl" {...handle}>
              menu
            </span>
          </div>
        </div>
        <div className="h-full relative flex items-center" style={coverBox}>
          <BookCover libraryItem={libraryItem} width={coverWidth} bookCoverAspectRatio={bookCoverAspectRatio} />
          <div className="absolute top-0 left-0 bg-black/50 flex items-center justify-center h-full w-full z-10" style={isHovering && showPlayBtn ? undefined : { display: 'none' }}>
            <div className="w-8 h-8 bg-white/20 rounded-full flex items-center justify-center hover:bg-white/40 cursor-pointer" onClick={playClick}>
              <span className="material-symbols fill text-2xl">play_arrow</span>
            </div>
          </div>
        </div>
        <div className="grow overflow-hidden max-w-48 md:max-w-md h-full flex items-center px-2 md:px-3">
          <div>
            <div className="truncate max-w-48 md:max-w-md">
              <Link to="/item/$id" params={{ id: libraryItem.id }} className="truncate hover:underline text-sm md:text-base">
                {itemTitle}
              </Link>
            </div>
            <div className="truncate max-w-48 md:max-w-md text-xs md:text-sm text-gray-300">
              {bookAuthors.map((author, index) => (
                <Fragment key={author.id}>
                  <Link to="/author/$id" params={{ id: author.id }} className="truncate hover:underline">
                    {author.name}
                  </Link>
                  {index < bookAuthors.length - 1 && <span>,&nbsp;</span>}
                </Fragment>
              ))}
              {episode && (
                <Link to="/item/$id" params={{ id: libraryItem.id }} className="truncate hover:underline">
                  {mediaMetadata.title}
                </Link>
              )}
            </div>
            <p className="text-xs md:text-sm text-gray-400">{itemDuration}</p>
          </div>
        </div>
      </div>
      <div className={cn('w-40 absolute top-0 -right-24 h-full transform transition-transform', !isHovering ? 'translate-x-0' : translateDistance)}>
        <div className="flex h-full items-center">
          <Tooltip html text={userIsFinished ? strings.MessageMarkAsNotFinished : strings.MessageMarkAsFinished} direction="top">
            <ReadIconBtn disabled={isProcessingReadUpdate} isRead={userIsFinished} borderless className="mx-1 mt-0.5" onClick={toggleFinished} />
          </Tooltip>
          {userCanUpdate && (
            <div className={cn('mx-1', !isHovering && 'ml-6')}>
              <IconBtn icon="edit" borderless ariaLabel={strings.LabelEdit} onClick={() => onEdit(item)} />
            </div>
          )}
          <div className={cn('mx-1', !isHovering && 'ml-6')}>
            <IconBtn icon="close" borderless ariaLabel={strings.ButtonRemove} onClick={removeClick} />
          </div>
        </div>
      </div>
    </div>
  )
}
