import { useNavigate } from '@tanstack/react-router'
import { useState, type CSSProperties, type MouseEvent } from 'react'
import { useBookCoverAspectRatio } from '@/api/libraries'
import type { Collection } from '@/api/types/misc'
import { cn } from '@/lib/cn'
import { Constants } from '@/lib/constants'
import { userCan } from '@/lib/permissions'
import { useSession } from '@/stores/session'
import { useUserSettings } from '@/stores/user-settings'
import { CollectionCover } from '../covers/CollectionCover'

export interface LazyCollectionCardProps {
  index: number
  /** Legacy `collectionMount`. */
  collectionMount: Collection | null | undefined
  width?: number
  height?: number
  bookshelfView?: number
  onEdit?: (collection: Collection) => void
  className?: string
  style?: CSSProperties
}

const prevent = (e: MouseEvent) => e.preventDefault()

/** Legacy `cards/LazyCollectionCard.vue`. */
export function LazyCollectionCard({ index, collectionMount, width, height = 192, bookshelfView = 0, onEdit, className, style }: LazyCollectionCardProps) {
  const navigate = useNavigate()
  const bookCoverAspectRatio = useBookCoverAspectRatio()
  const sizeMultiplier = useUserSettings((s) => s.settings.bookshelfCoverSize / 120)
  const userCanUpdate = useSession((s) => userCan(s.user, 'update'))
  const [isHovering, setIsHovering] = useState(false)
  const collection = collectionMount ?? null
  const coverHeight = height * sizeMultiplier
  const cardWidth = width || (coverHeight / bookCoverAspectRatio) * 2
  // Legacy bug kept: reads the `width` prop (unset on the bookshelf), so always 0.9 there
  const labelFontSize = width !== undefined && width < 160 ? 0.75 : 0.9
  const title = collection ? collection.name : ''
  const books = collection ? collection.books || [] : []
  const isAlternativeBookshelfView = bookshelfView == Constants.BookshelfView.DETAIL
  const rssFeed = collection ? collection.rssFeed : null

  const clickCard = () => {
    if (!collection) return
    void navigate({ to: `/collection/${collection.id}` })
  }
  const clickEdit = (e: MouseEvent) => {
    e.stopPropagation()
    e.preventDefault()
    if (collection) onEdit?.(collection)
  }

  return (
    <div id={`collection-card-${index}`} role="button" style={{ width: cardWidth + 'px', ...style }} className={cn('absolute top-0 left-0 rounded-xs z-30 cursor-pointer', className)} onMouseDown={prevent} onMouseUp={prevent} onMouseMove={prevent} onMouseOver={() => setIsHovering(true)} onMouseLeave={() => setIsHovering(false)} onClick={clickCard}>
      <div className="relative" style={{ height: coverHeight + 'px' }}>
        <div className="absolute top-0 left-0 w-full box-shadow-book shadow-height" />
        <div className="w-full h-full bg-primary relative rounded-sm overflow-hidden">
          <CollectionCover bookItems={books} width={cardWidth} height={coverHeight} bookCoverAspectRatio={bookCoverAspectRatio} />
        </div>
        <div style={isHovering && userCanUpdate ? undefined : { display: 'none' }} className="w-full h-full absolute top-0 left-0 z-10 bg-black/40 pointer-events-none">
          <div className="absolute pointer-events-auto" style={{ top: '0.5em', right: '0.5em' }} onClick={clickEdit}>
            <span className="material-symbols text-white/75 hover:text-white/100" style={{ fontSize: '1.25em' }}>
              edit
            </span>
          </div>
        </div>

        {!isHovering && rssFeed && (
          <span className="absolute z-10 material-symbols text-success" style={{ top: '0.5em', left: '0.5em', fontSize: '1.5em' }}>
            rss_feed
          </span>
        )}
      </div>

      {!isAlternativeBookshelfView ? (
        <div className="categoryPlacard absolute z-30 left-0 right-0 mx-auto -bottom-6e h-6e rounded-md text-center" style={{ width: Math.min(200, cardWidth) + 'px' }}>
          <div className="w-full h-full shinyBlack flex items-center justify-center rounded-xs border" style={{ padding: '0em 0.5em' }}>
            <p className="truncate" style={{ fontSize: labelFontSize + 'em' }}>
              {title}
            </p>
          </div>
        </div>
      ) : (
        <div className="relative z-30 left-0 right-0 mx-auto h-8e py-1e rounded-md text-center">
          <p className="truncate" style={{ fontSize: labelFontSize + 'em' }}>
            {title}
          </p>
        </div>
      )}
    </div>
  )
}
