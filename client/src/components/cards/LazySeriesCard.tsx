import { useNavigate } from '@tanstack/react-router'
import { useState, type CSSProperties } from 'react'
import { useBookCoverAspectRatio } from '@/api/libraries'
import type { ShelfSeries } from '@/api/types/bookshelf'
import type { LibraryItem } from '@/api/types/library-item'
import { cn } from '@/lib/cn'
import { Constants } from '@/lib/constants'
import { elapsedPrettyExtended, formatDate } from '@/lib/format'
import { getString, useStrings } from '@/lib/i18n'
import { getMediaProgress } from '@/lib/permissions'
import { useLibraryStore } from '@/stores/library'
import { useSession } from '@/stores/session'
import { useUserSettings } from '@/stores/user-settings'
import { GroupCover } from '../covers/GroupCover'

export interface LazySeriesCardProps {
  index: number
  /** Legacy `seriesMount`. */
  seriesMount: ShelfSeries | null | undefined
  width?: number
  height?: number
  bookshelfView?: number
  sortingIgnorePrefix?: boolean
  orderBy?: string | null
  className?: string
  style?: CSSProperties
}

/** Legacy `cards/LazySeriesCard.vue`. */
export function LazySeriesCard({ index, seriesMount, width, height = 192, bookshelfView = 0, sortingIgnorePrefix, orderBy, className, style }: LazySeriesCardProps) {
  const strings = useStrings()
  const navigate = useNavigate()
  const bookCoverAspectRatio = useBookCoverAspectRatio()
  const sizeMultiplier = useUserSettings((s) => s.settings.bookshelfCoverSize / 120)
  const dateFormat = useSession((s) => s.serverSettings?.dateFormat)
  const user = useSession((s) => s.user)
  const currentLibraryId = useLibraryStore((s) => s.currentLibraryId)
  const [isHovering, setIsHovering] = useState(false)

  const series = seriesMount ?? null
  const coverHeight = height * sizeMultiplier
  const cardWidth = width || (coverHeight / bookCoverAspectRatio) * 2
  // Legacy bug kept: reads the `width` prop (unset on the bookshelf), so always 0.9 there
  const labelFontSize = width !== undefined && width < 160 ? 0.75 : 0.9
  const seriesId = series?.id || ''
  const title = series?.name || ''
  const displayTitle = sortingIgnorePrefix ? series?.nameIgnorePrefix || title || ' ' : title || ' '
  const books = series?.books || []

  let displaySortLine: string | null = null
  if (orderBy === 'addedAt') displaySortLine = getString('LabelAddedDate', [formatDate(series?.addedAt || 0, dateFormat)])
  else if (orderBy === 'totalDuration') displaySortLine = `${strings.LabelDuration} ${elapsedPrettyExtended(series?.totalDuration || 0, false)}`
  else if (orderBy === 'lastBookUpdated') displaySortLine = `${strings.LabelLastBookUpdated} ${formatDate(Math.max(...books.map((x) => x.updatedAt), 0), dateFormat)}`
  else if (orderBy === 'lastBookAdded') displaySortLine = `${strings.LabelLastBookAdded} ${formatDate(Math.max(...books.map((x) => x.addedAt), 0), dateFormat)}`

  const seriesBookProgress = books.map((b) => getMediaProgress(user, b.id)).filter((p) => !!p)
  const seriesBooksFinished = seriesBookProgress.filter((p) => p.isFinished)
  let seriesPercentInProgress = 0
  if (books.length) {
    let progressPercent = 0
    for (const p of seriesBookProgress) progressPercent += p.isFinished ? 1 : p.progress || 0
    seriesPercentInProgress = Math.min(1, Math.max(0, progressPercent / books.length))
  }
  const isSeriesFinished = books.length === seriesBooksFinished.length
  const hasValidCovers = books.length > 0
  const isAlternativeBookshelfView = bookshelfView == Constants.BookshelfView.DETAIL
  const rssFeed = series?.rssFeed

  const clickCard = () => {
    if (!series) return
    void navigate({ to: `/library/${currentLibraryId}/series/${seriesId}` })
  }

  const prevent = (e: { preventDefault: () => void }) => e.preventDefault()

  return (
    <div data-testid="card" id={`series-card-${index}`} tabIndex={0} style={{ width: cardWidth + 'px', ...style }} className={cn('absolute rounded-xs z-30 cursor-pointer', className)} onMouseDown={prevent} onMouseUp={prevent} onMouseMove={prevent} onMouseOver={() => setIsHovering(true)} onMouseLeave={() => setIsHovering(false)} onClick={clickCard}>
      <div data-testid="covers-area" className="relative" style={{ height: coverHeight + 'px' }}>
        <div className="absolute top-0 left-0 w-full box-shadow-book shadow-height" />
        <div className="w-full h-full bg-primary relative rounded-sm overflow-hidden z-0">{series && <GroupCover id={seriesId} name={displayTitle} bookItems={books as unknown as LibraryItem[]} width={cardWidth} height={coverHeight} bookCoverAspectRatio={bookCoverAspectRatio} />}</div>

        <div data-testid="seriesLengthMarker" className="absolute rounded-lg bg-black/90 box-shadow-md z-20" style={{ top: '0.375em', right: '0.375em', padding: '0.1em 0.25em', backgroundColor: '#cd9d49dd' }}>
          <p style={{ fontSize: '0.8em' }} role="status" aria-label={strings.LabelNumberOfBooks}>
            {books.length}
          </p>
        </div>

        {seriesPercentInProgress > 0 && <div data-testid="seriesProgressBar" className={cn('absolute bottom-0 left-0 h-1e shadow-xs max-w-full z-10 rounded-b w-full box-shadow-progressbar', isSeriesFinished ? 'bg-success' : 'bg-yellow-400')} style={{ width: seriesPercentInProgress * 100 + '%' }} />}

        {hasValidCovers && (
          <div data-testid="hoveringDisplayTitle" aria-hidden="true" className={cn('bg-black/60 absolute top-0 left-0 w-full h-full flex items-center justify-center text-center transition-opacity', !isHovering && 'opacity-0')} style={{ padding: '1em' }}>
            <p style={{ fontSize: '1.2em' }}>{displayTitle}</p>
          </div>
        )}

        {!isHovering && rssFeed && (
          <span data-testid="rssFeedMarker" className="absolute z-10 material-symbols text-success" style={{ top: '0.5em', left: '0.5em', fontSize: '1.5em' }}>
            rss_feed
          </span>
        )}
      </div>

      {!isAlternativeBookshelfView ? (
        <div data-testid="standardBottomText" className="categoryPlacard absolute z-10 left-0 right-0 mx-auto -bottom-6e h-6e rounded-md text-center" style={{ width: Math.min(200, cardWidth) + 'px' }}>
          <div className="w-full h-full shinyBlack flex items-center justify-center rounded-xs border" style={{ padding: '0em 0.5em' }}>
            <p data-testid="standardBottomDisplayTitle" className="truncate" style={{ fontSize: labelFontSize + 'em' }}>
              {displayTitle}
            </p>
          </div>
        </div>
      ) : (
        <div data-testid="detailBottomText" className="relative z-30 left-0 right-0 mx-auto py-1e rounded-md text-center">
          <p data-testid="detailBottomDisplayTitle" className="truncate" style={{ fontSize: labelFontSize + 'em' }}>
            {displayTitle}
          </p>
          {displaySortLine && (
            <p data-testid="detailBottomSortLine" className="truncate text-gray-400" style={{ fontSize: '0.8em' }}>
              {displaySortLine}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
