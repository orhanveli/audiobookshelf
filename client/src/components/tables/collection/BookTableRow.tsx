import { Link } from '@tanstack/react-router'
import { Fragment, useState } from 'react'
import type { ExpandedBook } from '@/api/types/collections'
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
import { usePlayerStore } from '@/stores/player'
import { useSession } from '@/stores/session'
import type { HandleProps } from '../library/SortableRows'

export interface BookTableRowProps {
  collectionId: string
  book: ExpandedBook
  isDragging: boolean
  bookCoverAspectRatio: number
  handle: HandleProps
  onEdit: (book: ExpandedBook) => void
}

/** Legacy `tables/collection/BookTableRow.vue`. */
export function BookTableRow({ collectionId, book, isDragging, bookCoverAspectRatio, handle, onEdit }: BookTableRowProps) {
  const strings = useStrings()
  const user = useSession((s) => s.user)
  const { isMobile } = useWindowSize()
  const isStreaming = usePlayerStore((s) => s.streamLibraryItem?.id === book.id)
  const [isHovering, setIsHovering] = useState(false)
  const [isProcessingReadUpdate, setIsProcessingReadUpdate] = useState(false)
  // Legacy watch: a drag starting ends the hover.
  const [wasDragging, setWasDragging] = useState(isDragging)
  if (wasDragging !== isDragging) {
    setWasDragging(isDragging)
    if (isDragging) setIsHovering(false)
  }

  const media = book.media
  const metadata = media.metadata
  const bookTitle = metadata.title || ''
  const bookAuthors = metadata.authors || []
  const seriesList = (metadata.series || []).map((se) => ({ ...se, text: se.sequence ? `${se.name} #${se.sequence}` : se.name }))
  const tracks = media.tracks || []
  const showPlayBtn = !book.isMissing && !book.isInvalid && !isStreaming && !!tracks.length
  const userIsFinished = !!getMediaProgress(user, book.id)?.isFinished
  const userCanUpdate = userCan(user, 'update')
  const coverSize = isMobile ? 30 : 50
  const coverHeight = coverSize * 1.6
  const coverWidth = bookCoverAspectRatio === 1 ? coverSize * 1.6 : coverSize
  const translateDistance = userCanUpdate ? '-translate-x-24' : 'translate-x-0'

  const playClick = () => {
    bus.emit('play-item', {
      libraryItemId: book.id,
      queueItems: [{ libraryItemId: book.id, libraryId: book.libraryId, episodeId: null, title: bookTitle, subtitle: bookAuthors.map((au) => au.name).join(', '), caption: '', duration: media.duration || null, coverPath: media.coverPath || null }]
    })
  }

  const toggleFinished = () => {
    const isFinished = !userIsFinished
    setIsProcessingReadUpdate(true)
    api
      .patch(`/api/me/progress/${book.id}`, { isFinished })
      .then(() => setIsProcessingReadUpdate(false))
      .catch((error: unknown) => {
        console.error('Failed', error)
        setIsProcessingReadUpdate(false)
        toast.error(isFinished ? strings.ToastItemMarkedAsFinishedFailed : strings.ToastItemMarkedAsNotFinishedFailed)
      })
  }

  const removeClick = () => {
    api
      .delete(`/api/collections/${collectionId}/book/${book.id}`)
      .then((updatedCollection) => {
        console.log(`Book removed from collection`, updatedCollection)
        toast.success(strings.ToastRemoveItemFromCollectionSuccess)
      })
      .catch((error: unknown) => {
        console.error('Failed to remove book from collection', error)
        toast.error(strings.ToastRemoveItemFromCollectionFailed)
      })
  }

  const coverBox = { width: coverWidth + 'px', minWidth: coverWidth + 'px', maxWidth: coverWidth + 'px' }
  return (
    <div data-testid="collection-book-row" className={cn('w-full px-1 md:px-2 py-2 overflow-hidden relative', isHovering && 'bg-white/5', !isDragging && 'collection-book-item')} onMouseOver={() => !isDragging && setIsHovering(true)} onMouseLeave={() => setIsHovering(false)}>
      <div className="flex h-18 md:h-[5.5rem]">
        <div className="w-10 min-w-10 md:w-16 md:max-w-16 h-full">
          <div className="flex h-full items-center justify-center">
            <span className="material-symbols drag-handle text-lg md:text-xl" {...handle}>
              menu
            </span>
          </div>
        </div>
        <div className="h-full flex items-center" style={coverBox}>
          <div className="relative" style={{ height: coverHeight + 'px', minHeight: coverHeight + 'px', maxHeight: coverHeight + 'px' }}>
            <BookCover libraryItem={book} width={coverWidth} bookCoverAspectRatio={bookCoverAspectRatio} />
            <div className="absolute top-0 left-0 flex items-center justify-center bg-black/50 h-full w-full z-10" style={isHovering && showPlayBtn ? undefined : { display: 'none' }}>
              <div className="w-8 h-8 bg-white/20 rounded-full flex items-center justify-center hover:bg-white/40 cursor-pointer" onClick={playClick}>
                <span className="material-symbols fill text-2xl">play_arrow</span>
              </div>
            </div>
          </div>
        </div>
        <div className="grow overflow-hidden max-w-48 md:max-w-md h-full flex items-center px-2 md:px-3">
          <div>
            <div className="truncate max-w-48 md:max-w-md">
              <Link to="/item/$id" params={{ id: book.id }} className="truncate hover:underline text-sm md:text-base">
                {bookTitle}
              </Link>
            </div>
            <div className="truncate max-w-48 md:max-w-md text-xs md:text-sm text-gray-300">
              {seriesList.map((se) => (
                <Link key={se.id} to="/library/$library/series/{-$id}" params={{ library: book.libraryId, id: se.id }} className="hover:underline font-sans text-gray-300">
                  {' '}
                  {se.text}
                </Link>
              ))}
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
            </div>
            {!!media.duration && <p className="text-xs md:text-sm text-gray-400">{elapsedPretty(media.duration)}</p>}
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
              <IconBtn icon="edit" borderless ariaLabel={strings.LabelEdit} onClick={() => onEdit(book)} />
            </div>
          )}
          {userCanUpdate && (
            <div className="mx-1">
              <IconBtn icon="close" borderless ariaLabel={strings.ButtonRemove} onClick={removeClick} />
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
