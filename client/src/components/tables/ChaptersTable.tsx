import { useParams } from '@tanstack/react-router'
import { useState } from 'react'
import type { LibraryItem } from '@/api/types/library-item'
import type { QueueItem } from '@/stores/player'
import { bus } from '@/lib/bus'
import { cn } from '@/lib/cn'
import { secondsToTimestamp } from '@/lib/format'
import { useStrings } from '@/lib/i18n'
import { userCan } from '@/lib/permissions'
import { useRouteName } from '@/lib/route-name'
import { isMediaStreaming, usePlayerStore } from '@/stores/player'
import { useSession } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { Btn } from '../ui/Btn'

export interface ChaptersTableProps {
  libraryItem: LibraryItem
  keepOpen?: boolean
  /** Legacy `@close`. */
  onClose?: () => void
  /** Legacy `class` at the call site; applied to the component's own root element. */
  className?: string
}

/** Legacy `components/tables/ChaptersTable.vue`: collapsible chapter list; a start time plays from there (asks first unless this item is playing). */
export function ChaptersTable({ libraryItem, keepOpen, onClose, className }: ChaptersTableProps) {
  const strings = useStrings()
  const [expanded, setExpanded] = useState(false)
  const userCanUpdate = useSession((s) => userCan(s.user, 'update'))
  const routeName = useRouteName()
  const routeParams = useParams({ strict: false })
  const libraryItemId = libraryItem.id
  const media = libraryItem.mediaType === 'book' ? libraryItem.media : null
  const metadata = libraryItem.media.metadata
  const chapters = media?.chapters || []

  const goToTimestamp = (time: number) => {
    const queueItem: QueueItem = {
      libraryItemId,
      libraryId: libraryItem.libraryId,
      episodeId: null,
      title: metadata.title ?? '',
      subtitle: (media?.metadata.authors || []).map((au) => au.name).join(', '),
      caption: '',
      duration: media?.duration || null,
      coverPath: libraryItem.media.coverPath || null
    }
    const play = () => bus.emit('play-item', { libraryItemId, episodeId: null, startTime: time, queueItems: [queueItem] })
    if (isMediaStreaming(usePlayerStore.getState(), libraryItemId)) {
      play()
    } else {
      useUiStore.getState().showConfirm({
        message: `Start playback for "${metadata.title}" at ${secondsToTimestamp(time)}?`,
        callback: (confirmed) => {
          if (confirmed) play()
        },
        type: 'yesNo'
      })
    }
  }

  // Used for the Chapters tab in the edit modal
  const clickEditChapters = () => {
    if (routeName === 'audiobook-id-chapters' && routeParams.id === libraryItem.id) onClose?.()
  }

  return (
    <div className={cn('w-full my-2', className)}>
      <div
        className="w-full bg-primary px-6 py-2 flex items-center cursor-pointer"
        onClick={(e) => {
          e.stopPropagation()
          setExpanded(!expanded)
        }}
      >
        <p className="pr-4">{strings.HeaderChapters}</p>
        <span className="bg-black-400 rounded-xl py-1 px-2 text-sm font-mono">{chapters.length}</span>
        <div className="grow" />
        {userCanUpdate && (
          <Btn small to={`/audiobook/${libraryItemId}/chapters`} color="bg-primary" className="mr-2" onClick={clickEditChapters}>
            {strings.ButtonEditChapters}
          </Btn>
        )}
        {!keepOpen && (
          <div className={cn('cursor-pointer h-10 w-10 rounded-full hover:bg-black-400 flex justify-center items-center duration-500', expanded && 'transform rotate-180')}>
            <span className="material-symbols text-4xl">&#xe313;</span>
          </div>
        )}
      </div>
      {(expanded || keepOpen) && (
        <table className="text-sm tracksTable transition-slide" data-state="open">
          <tbody>
            <tr>
              <th className="text-left w-16">
                <span className="px-4">Id</span>
              </th>
              <th className="text-left">{strings.LabelTitle}</th>
              <th className="text-center">{strings.LabelStart}</th>
              <th className="text-center">{strings.LabelDuration}</th>
            </tr>
            {chapters.map((chapter) => (
              <tr key={chapter.id}>
                <td className="text-left">
                  <p className="px-4">{chapter.id}</p>
                </td>
                <td dir="auto">{chapter.title}</td>
                <td
                  className="font-mono text-center hover:underline cursor-pointer"
                  onClick={(e) => {
                    e.stopPropagation()
                    goToTimestamp(chapter.start)
                  }}
                >
                  {secondsToTimestamp(chapter.start)}
                </td>
                <td className="font-mono text-center">{secondsToTimestamp(Math.max(0, chapter.end - chapter.start))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}
