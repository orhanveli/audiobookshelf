import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { ShelfLibraryItem, ShelfSeries } from '@/api/types/bookshelf'
import type { LibraryItem, PodcastEpisode } from '@/api/types/library-item'
import type { Author } from '@/api/types/misc'
import { cn } from '@/lib/cn'
import { useStrings } from '@/lib/i18n'
import { useUiStore, type EditItemTab } from '@/stores/ui'
import { AuthorCard } from '../cards/AuthorCard'
import { LazyBookCard } from '../cards/LazyBookCard'
import { LazySeriesCard } from '../cards/LazySeriesCard'
import { NarratorCard } from '../cards/NarratorCard'

export type ItemSliderType = 'book' | 'podcast' | 'episode' | 'series' | 'authors' | 'narrators'

export interface ItemSliderProps {
  /** Legacy default slot: the heading left of the scroll buttons (a string, or a link and caption on the author page). */
  title: ReactNode
  items: unknown[]
  type?: ItemSliderType
  /** Legacy default DETAIL; the author page passes AUTHOR. */
  bookshelfView?: number
  shelfId?: string
  continueListeningShelf?: boolean
  /** Card height before the size multiplier (each card's default when unset). */
  height?: number
  className?: string
  /** Legacy `@selectEntity`. */
  onSelectEntity?: (p: { entity: ShelfLibraryItem; shiftKey: boolean }) => void
}

type Keyed = { id?: string; name?: string; recentEpisode?: { id: string } }

/** Legacy shelf `editItem`: the edit modal pages through the shelf's items. */
export function openEditItem(items: { id?: string }[], libraryItem: LibraryItem, tab?: EditItemTab) {
  const ui = useUiStore.getState()
  ui.setBookshelfBookIds(items.map((e) => e.id ?? ''))
  ui.openGlobalModal({ kind: 'editItem', libraryItem, tab: tab || 'details' })
}

/** Legacy shelf `editEpisode`. */
export function openEditEpisode({ libraryItem, episode }: { libraryItem: LibraryItem; episode: PodcastEpisode }) {
  const ui = useUiStore.getState()
  ui.setEpisodeTableEpisodeIds([episode.id])
  ui.openGlobalModal({ kind: 'editEpisode', libraryItem, episode })
}

/** Legacy shelf `editAuthor`. */
export function openEditAuthor(author: Author) {
  useUiStore.getState().openGlobalModal({ kind: 'editAuthor', author })
}
const itemId = (type: ItemSliderType, item: Keyed) => (type === 'episode' ? item.recentEpisode?.id : type === 'narrators' ? item.name : item.id)

/** Legacy `widgets/ItemSlider.vue`: one horizontally scrolling home shelf. */
export function ItemSlider({ title, items, type = 'book', bookshelfView = 1, shelfId = '', continueListeningShelf = false, height, className, onSelectEntity }: ItemSliderProps) {
  const strings = useStrings()
  const sliderRef = useRef<HTMLDivElement>(null)
  const [scroll, setScroll] = useState({ isScrollable: false, canScrollLeft: false, canScrollRight: false, clientWidth: 0 })

  const setScrollVars = useCallback(() => {
    const slider = sliderRef.current
    if (!slider) return
    const { scrollLeft, scrollWidth, clientWidth } = slider
    const scrollRemaining = Math.abs(scrollLeft + clientWidth - scrollWidth)
    setScroll({ clientWidth, isScrollable: scrollWidth > clientWidth, canScrollRight: scrollRemaining >= 1, canScrollLeft: scrollLeft > 0 })
  }, [])

  // Legacy `updated()` hook: re-measure after every render that changes the items
  useLayoutEffect(setScrollVars, [setScrollVars, items])

  const scrollRight = () => {
    const slider = sliderRef.current
    if (!scroll.canScrollRight || !slider) return
    slider.scrollLeft = Math.min(slider.scrollWidth - slider.clientWidth, slider.scrollLeft + scroll.clientWidth)
  }
  const scrollLeft = () => {
    const slider = sliderRef.current
    if (!scroll.canScrollLeft || !slider) return
    slider.scrollLeft = Math.max(0, slider.scrollLeft - scroll.clientWidth)
  }

  const editItem = (libraryItem: LibraryItem, tab?: EditItemTab) => openEditItem(items as Keyed[], libraryItem, tab)

  const renderCard = (item: unknown, index: number) => {
    switch (type) {
      case 'series':
        return <LazySeriesCard index={index} seriesMount={item as ShelfSeries} height={height} bookshelfView={bookshelfView} className="relative" />
      case 'authors':
        return <AuthorCard author={item as Author} height={height} onEdit={openEditAuthor} className="relative" />
      case 'narrators':
        return <NarratorCard narrator={item as { name: string; numBooks: number }} height={height} />
      default:
        return <LazyBookCard index={index} bookMount={item as ShelfLibraryItem} height={height} bookshelfView={bookshelfView} continueListeningShelf={continueListeningShelf} className="relative" onEdit={editItem} onEditEpisode={openEditEpisode} onEditPodcast={editItem} onSelect={onSelectEntity} />
    }
  }

  const btnClass = (enabled: boolean) => cn('w-8e h-8e mx-1e flex items-center justify-center rounded-full', enabled ? 'hover:bg-white/5 text-gray-300 hover:text-white' : 'text-white/40 cursor-text')

  return (
    <div className={cn('w-full', className)}>
      <div className="flex items-center py-3e">
        {title}
        <div className="grow" />
        {scroll.isScrollable && (
          <button data-testid="leftScrollButton" aria-label={strings.ButtonScrollLeft} className={btnClass(scroll.canScrollLeft)} onClick={scrollLeft}>
            <span className="material-symbols" style={{ fontSize: '1.5em' }}>
              chevron_left
            </span>
          </button>
        )}
        {scroll.isScrollable && (
          <button data-testid="rightScrollButton" aria-label={strings.ButtonScrollRight} className={btnClass(scroll.canScrollRight)} onClick={scrollRight}>
            <span className="material-symbols" style={{ fontSize: '1.5em' }}>
              chevron_right
            </span>
          </button>
        )}
      </div>
      <div data-testid="slider" ref={sliderRef} className="w-full overflow-y-hidden overflow-x-auto no-scroll" style={{ scrollBehavior: 'smooth' }} onScroll={setScrollVars}>
        <div className="flex space-x-4e">
          {items.map((item, index) => (
            <div data-testid="item" key={`${itemId(type, item as Keyed)}${shelfId}`}>
              {renderCard(item, index)}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
