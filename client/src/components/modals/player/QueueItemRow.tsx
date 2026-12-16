import { useState } from 'react'
import { useBookCoverAspectRatio } from '@/api/libraries'
import { getLibraryItemCoverSrcById, placeholderCoverSrc } from '@/lib/covers'
import { elapsedPretty } from '@/lib/format'
import { useStrings } from '@/lib/i18n'
import { isMediaStreaming, usePlayerStore, type QueueItem } from '@/stores/player'
import { PreviewCover } from '../../covers/PreviewCover'
import './QueueItemRow.css'

export interface QueueItemRowProps {
  item: QueueItem
  index: number
  onPlay: (item: QueueItem) => void
  onRemove: (item: QueueItem) => void
}

/** Legacy `modals/player/QueueItemRow.vue`. */
export function QueueItemRow({ item, index, onPlay, onRemove }: QueueItemRowProps) {
  const strings = useStrings()
  const [isHovering, setIsHovering] = useState(false)
  const bookCoverAspectRatio = useBookCoverAspectRatio()
  const isOpenInPlayer = usePlayerStore((s) => isMediaStreaming(s, item.libraryItemId, item.episodeId))
  const coverUrl = item.coverPath ? getLibraryItemCoverSrcById(item.libraryItemId) : placeholderCoverSrc
  const durationPretty = item.duration ? elapsedPretty(item.duration) : 'N/A'
  const wrapperClass = isOpenInPlayer ? 'bg-yellow-400/10' : index % 2 === 0 ? 'bg-gray-300/5 hover:bg-gray-300/10' : 'bg-bg hover:bg-gray-300/10'

  return (
    <div data-testid="queue-item-row" className={`w-full flex items-center px-4 py-2 ${wrapperClass}`} onMouseOver={() => setIsHovering(true)} onMouseLeave={() => setIsHovering(false)}>
      <PreviewCover src={coverUrl} width={48} bookCoverAspectRatio={bookCoverAspectRatio} showResolution={false} />
      <div className="grow px-2 py-1 queue-item-row-content truncate">
        <p className="text-gray-200 text-sm truncate">{item.title || ''}</p>
        <p className="text-gray-300 text-sm">{item.subtitle || ''}</p>
        {item.caption && <p className="text-gray-400 text-xs">{item.caption}</p>}
      </div>
      <div className="w-28">
        {isOpenInPlayer ? (
          <p className="text-sm text-right text-gray-400">{strings.ButtonPlaying}</p>
        ) : isHovering ? (
          <div className="flex items-center justify-end -mx-1">
            <button
              className="outline-hidden mx-1 flex items-center"
              onClick={(e) => {
                e.stopPropagation()
                onPlay(item)
              }}
            >
              <span className="material-symbols fill text-2xl text-success">play_arrow</span>
            </button>
            <button
              className="outline-hidden mx-1 flex items-center"
              onClick={(e) => {
                e.stopPropagation()
                onRemove(item)
              }}
            >
              <span className="material-symbols text-2xl text-error">close</span>
            </button>
          </div>
        ) : (
          <p className="text-gray-400 text-sm text-right">{durationPretty}</p>
        )}
      </div>
    </div>
  )
}
