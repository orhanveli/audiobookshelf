import { useEffect, useRef, useState, type CSSProperties } from 'react'
import type { PersonalizedShelf, ShelfGroup, ShelfLibraryItem, ShelfSeries } from '@/api/types/bookshelf'
import type { LibraryItem } from '@/api/types/library-item'
import type { Author } from '@/api/types/misc'
import { useStrings } from '@/lib/i18n'
import type { EditItemTab } from '@/stores/ui'
import { AuthorCard } from '../cards/AuthorCard'
import { GroupCard } from '../cards/GroupCard'
import { LazyBookCard } from '../cards/LazyBookCard'
import { LazySeriesCard } from '../cards/LazySeriesCard'
import { NarratorCard } from '../cards/NarratorCard'
import { openEditAuthor, openEditEpisode, openEditItem } from '../widgets/ItemSlider'
import './bookshelf.css'

export interface BookShelfRowProps {
  index: number
  shelf: PersonalizedShelf
  continueListeningShelf?: boolean
  /** Legacy `@selectEntity`. */
  onSelectEntity?: (p: { entity: ShelfLibraryItem; shiftKey: boolean }) => void
}

const hidden = (visible: boolean): CSSProperties | undefined => (visible ? undefined : { display: 'none' })

/** Legacy `components/app/BookShelfRow.vue`: one wooden home shelf (STANDARD home view). */
export function BookShelfRow({ shelf, continueListeningShelf = false, onSelectEntity }: BookShelfRowProps) {
  const strings = useStrings()
  const shelfRef = useRef<HTMLDivElement>(null)
  const [canScrollRight, setCanScrollRight] = useState(false)
  const [canScrollLeft, setCanScrollLeft] = useState(false)
  const [isScrolling, setIsScrolling] = useState(false)
  const scrollTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const paddingLeft = window.innerWidth < 768 ? 1 : 2.5

  const checkCanScroll = () => {
    const el = shelfRef.current
    if (!el) return
    if (el.scrollWidth > el.clientWidth) {
      setCanScrollRight(el.scrollLeft === 0)
      setCanScrollLeft(el.scrollLeft > 0)
    } else {
      setCanScrollRight(false)
      setCanScrollLeft(false)
    }
  }

  // Legacy `updatedBookCard`: re-check 100ms after the cards change
  useEffect(() => {
    const timer = setTimeout(checkCanScroll, 100)
    return () => clearTimeout(timer)
  }, [shelf.entities])
  useEffect(() => () => clearTimeout(scrollTimer.current), [])

  const scrolled = () => {
    clearTimeout(scrollTimer.current)
    scrollTimer.current = setTimeout(() => {
      setIsScrolling(false)
      checkCanScroll()
    }, 50)
  }
  const scrollTo = (left: number) => {
    if (!shelfRef.current) return
    setIsScrolling(true)
    shelfRef.current.scrollLeft = left
  }

  const entities = shelf.entities as unknown[]
  const editItem = (libraryItem: LibraryItem, tab?: EditItemTab) => openEditItem(entities as { id?: string }[], libraryItem, tab)
  const bookCard = (entity: ShelfLibraryItem, index: number, key: string, episode: boolean) => <LazyBookCard key={key} index={index} bookMount={entity} continueListeningShelf={continueListeningShelf} className="relative mx-2e" onSelect={onSelectEntity} onEdit={editItem} onEditPodcast={episode ? editItem : undefined} onEditEpisode={episode ? openEditEpisode : undefined} />

  return (
    <div className="relative">
      <div ref={shelfRef} className="w-full max-w-full bookshelf-row categorizedBookshelfRow relative overflow-x-scroll no-scroll overflow-y-hidden z-10" style={{ paddingLeft: paddingLeft + 'em' }} onScroll={scrolled}>
        <div className="w-full h-full pt-6e">
          {(shelf.type === 'book' || shelf.type === 'podcast') && <div className="flex items-center">{(entities as ShelfLibraryItem[]).map((entity, index) => bookCard(entity, index, entity.id, false))}</div>}
          {shelf.type === 'episode' && <div className="flex items-center">{(entities as ShelfLibraryItem[]).map((entity, index) => bookCard(entity, index, entity.recentEpisode?.id ?? String(index), true))}</div>}
          {shelf.type === 'series' && (
            <div className="flex items-center">
              {(entities as ShelfSeries[]).map((entity, index) => (
                <LazySeriesCard key={entity.name} index={index} seriesMount={entity} className="relative mx-2e" />
              ))}
            </div>
          )}
          {/* Unreachable like legacy: the categorized bookshelf never passes `tags` shelves */}
          {shelf.type === 'tags' && (
            <div className="flex items-center">
              {(entities as ShelfGroup[]).map((entity) => (
                <GroupCard key={entity.name} group={entity} className="relative mx-2e" />
              ))}
            </div>
          )}
          {shelf.type === 'authors' && (
            <div className="flex items-center">
              {(entities as Author[]).map((entity) => (
                <AuthorCard key={entity.id} author={entity} className="mx-2e" onEdit={openEditAuthor} />
              ))}
            </div>
          )}
          {shelf.type === 'narrators' && (
            <div className="flex items-center">
              {(entities as { name: string; numBooks: number }[]).map((entity) => (
                <NarratorCard key={entity.name} narrator={entity} className="mx-2e" />
              ))}
            </div>
          )}
        </div>
      </div>
      <div className="relative">
        <div className="relative text-center categoryPlacard transform z-30 top-0 left-4e md:left-8e w-44e rounded-md">
          <div className="w-full h-full shinyBlack flex items-center justify-center rounded-xs border" style={{ padding: '0em 0.5em' }}>
            <h2 style={{ fontSize: '0.9em' }}>{strings[shelf.labelStringKey as keyof typeof strings]}</h2>
          </div>
        </div>

        <div className="bookshelfDividerCategorized h-6e w-full absolute top-0 left-0 right-0 z-20" />
      </div>
      <button style={hidden(canScrollLeft && !isScrolling)} aria-label={strings.ButtonScrollLeft} className="hidden sm:flex absolute top-0 left-0 w-32 pr-8 bg-black book-shelf-arrow-left items-center justify-center cursor-pointer opacity-0 hover:opacity-100 z-40" onClick={() => scrollTo(0)}>
        <span className="material-symbols text-white" style={{ fontSize: '3.75em' }}>
          chevron_left
        </span>
      </button>
      <button style={hidden(canScrollRight && !isScrolling)} aria-label={strings.ButtonScrollRight} className="hidden sm:flex absolute top-0 right-0 w-32 pl-8 bg-black book-shelf-arrow-right items-center justify-center cursor-pointer opacity-0 hover:opacity-100 z-40" onClick={() => scrollTo(999)}>
        <span className="material-symbols text-white" style={{ fontSize: '3.75em' }}>
          chevron_right
        </span>
      </button>
    </div>
  )
}
