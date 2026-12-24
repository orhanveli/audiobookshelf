import { useEffect, useRef, useState } from 'react'
import { bookshelfKeys, useLibraryItemCount, usePersonalizedShelves, type SearchResultsBySection } from '@/api/bookshelf'
import { useCurrentLibrary } from '@/api/libraries'
import { queryClient } from '@/api/query-client'
import type { PersonalizedShelf, ShelfLibraryItem, ShelfSeries } from '@/api/types/bookshelf'
import type { LibraryItem } from '@/api/types/library-item'
import type { Author, MediaItemShare } from '@/api/types/misc'
import type { MediaProgress } from '@/api/types/user'
import { Constants } from '@/lib/constants'
import { useStrings } from '@/lib/i18n'
import { isAdminOrUp } from '@/lib/permissions'
import { useSocketEvent } from '@/lib/socket'
import { useLibraryStore } from '@/stores/library'
import { usePlayerStore } from '@/stores/player'
import { useSession } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { useUserSettings } from '@/stores/user-settings'
import { Btn } from '../ui/Btn'
import { CoverSizeWidget } from '../widgets/CoverSizeWidget'
import { ItemSlider, type ItemSliderType } from '../widgets/ItemSlider'
import { BookShelfRow } from './BookShelfRow'
import { EmptyLibrary } from './LazyBookshelf'

export interface BookShelfCategorizedProps {
  /** The search page's shelves (`results` instead of `/personalized`). */
  search?: boolean
  results?: SearchResultsBySection
}

const supportedTypes = ['book', 'podcast', 'episode', 'series', 'authors', 'narrators']

/** Legacy `setShelvesFromSearch`. */
function shelvesFromSearch(results: SearchResultsBySection | undefined): PersonalizedShelf[] {
  const shelves: PersonalizedShelf[] = []
  const add = (id: string, label: string, labelStringKey: string, type: string, entities: unknown[]) => shelves.push({ id, label, labelStringKey, type, entities: entities as PersonalizedShelf['entities'] } as PersonalizedShelf)
  if (results?.books?.length)
    add(
      'books',
      'Books',
      'LabelBooks',
      'book',
      results.books.map((res) => res.libraryItem)
    )
  if (results?.podcasts?.length)
    add(
      'podcasts',
      'Podcasts',
      'LabelPodcasts',
      'podcast',
      results.podcasts.map((res) => res.libraryItem)
    )
  if (results?.episodes?.length)
    add(
      'episodes',
      'Episodes',
      'LabelEpisodes',
      'episode',
      results.episodes.map((res) => res.libraryItem)
    )
  if (results?.series?.length)
    add(
      'series',
      'Series',
      'LabelSeries',
      'series',
      results.series.map((seriesObj) => ({ ...seriesObj.series, books: seriesObj.books, type: 'series' }))
    )
  if (results?.tags?.length)
    add(
      'tags',
      'Tags',
      'LabelTags',
      'tags',
      results.tags.map((tagObj) => ({ name: tagObj.name, books: tagObj.books || [], type: 'tags' }))
    )
  if (results?.authors?.length)
    add(
      'authors',
      'Authors',
      'LabelAuthors',
      'authors',
      results.authors.map((a) => ({ ...a, type: 'author' }))
    )
  if (results?.narrators?.length)
    add(
      'narrators',
      'Narrators',
      'LabelNarrators',
      'narrators',
      results.narrators.map((n) => ({ ...n, type: 'narrator' }))
    )
  return shelves
}

type Ent = ShelfLibraryItem & ShelfSeries & Author

/** Legacy `components/app/BookShelfCategorized.vue`: the library home (or search) shelves. */
export function BookShelfCategorized({ search = false, results }: BookShelfCategorizedProps) {
  const strings = useStrings()
  const sizeMultiplier = useUserSettings((s) => s.settings.bookshelfCoverSize / 120)
  const homeView = useSession((s) => s.serverSettings?.homeBookshelfView)
  const isAlternativeBookshelfView = (homeView === undefined || isNaN(homeView) ? Constants.BookshelfView.STANDARD : homeView) === Constants.BookshelfView.DETAIL
  const userIsAdminOrUp = useSession((s) => isAdminOrUp(s.user))
  const currentLibraryId = useLibraryStore((s) => s.currentLibraryId) ?? ''
  const libraryName = useCurrentLibrary()?.name ?? ''
  const streamLibraryItem = usePlayerStore((s) => s.streamLibraryItem)
  const personalized = usePersonalizedShelves(search ? null : currentLibraryId)
  const itemCount = useLibraryItemCount(currentLibraryId, !search && personalized.data?.length === 0)
  const [shelves, setShelves] = useState<PersonalizedShelf[]>([])
  const [loaded, setLoaded] = useState(false)
  const lastItemIndexSelected = useRef(-1)

  useEffect(() => {
    if (search || !personalized.data) return
    setShelves(personalized.data)
    setLoaded(true)
  }, [search, personalized.data])
  // Legacy `init` and the search page's `setShelvesFromSearch` after a new query
  useEffect(() => {
    if (!search) return
    setShelves(shelvesFromSearch(results))
    setLoaded(true)
  }, [search, results])

  const fetchCategories = () => void personalized.refetch()
  const supportedShelves = shelves.filter((shelf) => supportedTypes.includes(shelf.type))
  /** Applies `fn` to the entities of the shelves of `types` (legacy mutated them in place). */
  const mapShelves = (types: string[], fn: (entities: Ent[], shelf: PersonalizedShelf) => Ent[]) => setShelves((all) => all.map((shelf) => (types.includes(shelf.type) ? { ...shelf, entities: fn(shelf.entities as Ent[], shelf) } : shelf)))

  const selectEntity = ({ entity, shiftKey }: { entity: ShelfLibraryItem; shiftKey: boolean }, shelfIndex: number) => {
    const ui = useUiStore.getState()
    const isSelected = (id: string) => useUiStore.getState().selectedMediaItems.some((i) => i.id === id)
    const mediaItemOf = (e: ShelfLibraryItem) => {
      const media = e.media as { audioFile?: unknown; numTracks?: number; tracks?: unknown[] }
      return { id: e.id, mediaType: e.mediaType, hasTracks: e.mediaType === 'podcast' || media.audioFile || media.numTracks || (media.tracks && media.tracks.length) } as { id: string; mediaType: 'book' | 'podcast'; hasTracks?: boolean }
    }
    // Legacy indexes `shelves` with the index among the supported ones (they differ when a `tags` shelf comes first; kept)
    const shelf = shelves[shelfIndex]
    const entityShelfIndex = (shelf.entities as ShelfLibraryItem[]).findIndex((ent) => ent.id === entity.id)
    const indexOf = (shelf.shelfStartIndex as number) + entityShelfIndex
    const lastLastItemIndexSelected = lastItemIndexSelected.current
    lastItemIndexSelected.current = isSelected(entity.id) ? -1 : indexOf

    if (shiftKey && lastLastItemIndexSelected >= 0) {
      const loopStart = Math.min(indexOf, lastLastItemIndexSelected)
      const loopEnd = Math.max(indexOf, lastLastItemIndexSelected)
      const flattened = shelves.flatMap((s) => s.entities as ShelfLibraryItem[])
      let isSelecting = false
      for (let i = loopStart; i <= loopEnd; i++) {
        if (flattened[i] && !isSelected(flattened[i].id)) {
          isSelecting = true
          break
        }
      }
      if (isSelecting) lastItemIndexSelected.current = indexOf
      for (let i = loopStart; i <= loopEnd; i++) {
        if (flattened[i]) ui.setMediaItemSelected(mediaItemOf(flattened[i]), isSelecting)
        else console.error('Invalid entity index', i)
      }
    } else {
      ui.toggleMediaItemSelected(mediaItemOf(entity))
    }
  }

  const removeItemsFromContinueListeningReading = (mediaProgressItems: MediaProgress[], categoryId: string) =>
    setShelves((all) =>
      all.map((shelf) => {
        if (shelf.id !== categoryId) return shelf
        const entities = shelf.entities as ShelfLibraryItem[]
        if (shelf.type === 'book') return { ...shelf, entities: entities.filter((ent) => !mediaProgressItems.some((mp) => mp.libraryItemId === ent.id)) }
        if (shelf.type === 'episode') return { ...shelf, entities: entities.filter((ent) => !ent.recentEpisode || !mediaProgressItems.some((mp) => mp.libraryItemId === ent.id && mp.episodeId === ent.recentEpisode?.id)) }
        return shelf
      })
    )

  const libraryItemUpdated = (libraryItem: LibraryItem) => {
    mapShelves(['book', 'podcast'], (entities) => entities.map((ent) => (ent.id === libraryItem.id ? (libraryItem as Ent) : ent)))
    mapShelves(['series'], (entities) => entities.map((ent) => ({ ...ent, books: ent.books.map((book) => (book.id === libraryItem.id ? libraryItem : book)) })))
  }

  useSocketEvent('user_updated', (user) => {
    if (user.id !== useSession.getState().user?.id) return
    const hidden = user.seriesHideFromContinueListening
    if (hidden?.length) {
      setShelves((all) =>
        all.map((shelf) =>
          shelf.type == 'book' && shelf.id == 'continue-series'
            ? {
                ...shelf,
                entities: (shelf.entities as ShelfLibraryItem[]).filter((ent) => {
                  const series = (ent.media.metadata as { series?: { id: string } }).series
                  return !series || !hidden.includes(series.id)
                })
              }
            : shelf
        )
      )
    }
    if (user.mediaProgress.length) {
      const mediaProgressToHide = user.mediaProgress.filter((mp) => mp.hideFromContinueListening)
      removeItemsFromContinueListeningReading(mediaProgressToHide, 'continue-listening')
      removeItemsFromContinueListeningReading(mediaProgressToHide, 'continue-reading')
    }
  })
  useSocketEvent('author_updated', (author) => mapShelves(['authors'], (entities) => entities.map((ent) => (ent.id === author.id ? ({ ...ent, ...author } as Ent) : ent))))
  useSocketEvent('author_removed', (author) => mapShelves(['authors'], (entities) => entities.filter((ent) => ent.id != author.id)))
  useSocketEvent('item_updated', libraryItemUpdated)
  useSocketEvent('item_added', () => !search && fetchCategories())
  useSocketEvent('item_removed', (libraryItem) => {
    mapShelves(['book', 'podcast'], (entities) => entities.filter((ent) => ent.id !== libraryItem.id))
    mapShelves(['series'], (entities) => entities.map((ent) => ({ ...ent, books: ent.books.filter((book) => book.id !== libraryItem.id) })))
    void queryClient.invalidateQueries({ queryKey: bookshelfKeys.itemCount(currentLibraryId) })
  })
  useSocketEvent('items_updated', (items) => items.forEach(libraryItemUpdated))
  useSocketEvent('items_added', (libraryItems) => {
    // First items added to library
    const isThisLibrary = libraryItems.some((li) => li.libraryId === currentLibraryId)
    if (!shelves.length && !search && isThisLibrary) return fetchCategories()
    setShelves((all) =>
      all.map((shelf) => {
        if (shelf.id !== 'recently-added') return shelf
        const entities = [...(shelf.entities as ShelfLibraryItem[])]
        // Add to front of array
        for (const libraryItem of libraryItems) if (libraryItem.libraryId === currentLibraryId && !entities.some((ent) => ent.id === libraryItem.id)) entities.unshift(libraryItem)
        return { ...shelf, entities }
      })
    )
  })
  useSocketEvent('episode_added', (episodeWithLibraryItem) => {
    if (!search && episodeWithLibraryItem.libraryItem?.libraryId === currentLibraryId) fetchCategories()
  })
  const shareChanged = (share: MediaItemShare, mediaItemShare: MediaItemShare | null) => mapShelves(['book'], (entities) => entities.map((ent) => (ent.media.id === share.mediaItemId ? ({ ...ent, mediaItemShare } as Ent) : ent)))
  useSocketEvent('share_open', (share) => shareChanged(share, share))
  useSocketEvent('share_closed', (share) => shareChanged(share, null))

  const isContinue = (shelf: PersonalizedShelf) => shelf.id === 'continue-listening' || shelf.id === 'continue-reading'

  return (
    <div id="bookshelf" className="w-full max-w-full h-full overflow-y-scroll relative" style={{ fontSize: sizeMultiplier + 'rem' }}>
      {/* Cover size widget */}
      <CoverSizeWidget className="fixed right-4 z-50" style={{ bottom: streamLibraryItem ? '181px' : '16px' }} />

      {loaded && !shelves.length && !search ? (
        // Shelves can be empty while the library is not: podcast shelves only go back 60 days
        itemCount.isPending ? null : itemCount.data === 0 ? (
          <EmptyLibrary libraryId={currentLibraryId} libraryName={libraryName} userIsAdminOrUp={userIsAdminOrUp} />
        ) : (
          <div className="w-full flex flex-col items-center justify-center py-12">
            <p className="text-center text-2xl mb-4 py-4">{strings.MessageLibraryHomeNothingNew}</p>
            <Btn to={`/library/${currentLibraryId}/bookshelf`} className="w-52">
              {strings.ButtonLibrary}
            </Btn>
          </div>
        )
      ) : loaded && !shelves.length && search ? (
        <div className="w-full h-40 flex items-center justify-center">
          <p className="text-center text-xl py-4">{strings.MessageBookshelfNoResultsForQuery}</p>
        </div>
      ) : isAlternativeBookshelfView ? (
        <div className="w-full mb-24e">
          {supportedShelves.map((shelf, index) => (
            <ItemSlider key={index + '.'} shelfId={shelf.id} items={shelf.entities} continueListeningShelf={isContinue(shelf)} type={shelf.type as ItemSliderType} className="bookshelf-row pl-8e my-6e" onSelectEntity={(payload) => selectEntity(payload, index)} title={<h2 className="font-semibold text-gray-100">{strings[shelf.labelStringKey as keyof typeof strings]}</h2>} />
          ))}
        </div>
      ) : (
        <div className="w-full">
          {supportedShelves.map((shelf, index) => (
            <BookShelfRow key={index} index={index} shelf={shelf} continueListeningShelf={isContinue(shelf)} onSelectEntity={(payload) => selectEntity(payload, index)} />
          ))}
        </div>
      )}
    </div>
  )
}
