import { skipToken, useQuery } from '@tanstack/react-query'
import { useNavigate, useRouterState } from '@tanstack/react-router'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useEffect, useLayoutEffect, useReducer, useRef, useState, type UIEvent } from 'react'
import { flushSync } from 'react-dom'
import { buildBookshelfQuery, clearBookshelfPages, fetchBookshelfPage, requestLibraryScan, useBookshelfTotal } from '@/api/bookshelf'
import { ensureLibrary, useCurrentLibrary } from '@/api/libraries'
import { qk } from '@/api/keys'
import type { BookshelfEntity, ShelfLibraryItem, ShelfSeries } from '@/api/types/bookshelf'
import type { LibraryItem } from '@/api/types/library-item'
import type { Author, Collection, MediaItemShare, Playlist, TasksResponse } from '@/api/types/misc'
import { computeShelfLayout, getVisibleIndices, type ShelfLayout } from '@/lib/bookshelf-layout'
import { cn } from '@/lib/cn'
import { Constants } from '@/lib/constants'
import { decode } from '@/lib/encode'
import { getString, useStrings } from '@/lib/i18n'
import { isAdminOrUp } from '@/lib/permissions'
import { useSocketEvent } from '@/lib/socket'
import { toast } from '@/lib/toast'
import { useLibraryStore } from '@/stores/library'
import { usePlayerStore } from '@/stores/player'
import { useSession } from '@/stores/session'
import { useUiStore, type EditItemTab } from '@/stores/ui'
import { updateUserSettings, useUserSettings } from '@/stores/user-settings'
import { AuthorCard } from '../cards/AuthorCard'
import { LazyBookCard } from '../cards/LazyBookCard'
import { LazyCollectionCard } from '../cards/LazyCollectionCard'
import { LazyPlaylistCard } from '../cards/LazyPlaylistCard'
import { LazySeriesCard } from '../cards/LazySeriesCard'
import { Btn } from '../ui/Btn'
import { Tooltip } from '../ui/Tooltip'
import { CoverSizeWidget } from '../widgets/CoverSizeWidget'
import './bookshelf.css'

export interface LazyBookshelfProps {
  /** Legacy `page`: '' (library items), `series`, `collections`, `playlists`, `authors` or `series-books`. */
  page?: string
  /** The series of a `series-books` shelf. */
  seriesId?: string
}

type Entity = ShelfLibraryItem | ShelfSeries | Collection | Playlist | Author
type WithId = { id: string }

interface Engine {
  initialized: boolean
  entities: (Entity | undefined)[]
  total: number
  totalShelves: number
  pagesLoaded: Record<number, Promise<void> | undefined>
  /** Legacy `entityIndexesMounted`: cards are drawn only for these indexes (skeletons elsewhere). */
  mounted: Set<number>
  /** Legacy `entityComponentRefs` keys: every index mounted since the last `destroyEntityComponents` (reset, rebuild). */
  created: Set<number>
  isFetching: boolean
  pendingReset: boolean
  /** Legacy `currentSFQueryString`. */
  query: string | null
  layout: ShelfLayout | null
  bookshelfHeight: number
  booksPerFetch: number
  currentBookWidth: number
  card: { cardWidth: number; cardHeight: number; coverHeight: number }
  currScrollTop: number
  lastScrollTop: number
  lastTimestamp: number
  currFirstEntityIndex: number
  currLastEntityIndex: number
  scrollTimeout?: ReturnType<typeof setTimeout>
  postScrollTimeout?: ReturnType<typeof setTimeout>
  resizeTimeout?: ReturnType<typeof setTimeout>
  lastItemIndexSelected: number
  routeFullPath: string
  dead: boolean
}

const newEngine = (): Engine => ({
  initialized: false,
  entities: [],
  total: 0,
  totalShelves: 0,
  pagesLoaded: {},
  mounted: new Set(),
  created: new Set(),
  isFetching: false,
  pendingReset: false,
  query: null,
  layout: null,
  bookshelfHeight: 0,
  booksPerFetch: 0,
  currentBookWidth: 0,
  card: { cardWidth: 0, cardHeight: 0, coverHeight: 0 },
  currScrollTop: 0,
  lastScrollTop: 0,
  lastTimestamp: 0,
  currFirstEntityIndex: -1,
  currLastEntityIndex: -1,
  lastItemIndexSelected: -1,
  routeFullPath: '',
  dead: false
})

const currentPath = () => window.location.pathname + (window.location.search || '')

/**
 * Legacy `components/app/LazyBookshelf.vue`: the paged, virtualized library bookshelf. One virtual row is one shelf;
 * pages of `booksPerFetch` entities load as shelves scroll into view, each page requested once.
 */
export function LazyBookshelf({ page = '', seriesId }: LazyBookshelfProps) {
  const strings = useStrings()
  const navigate = useNavigate()
  const entityName = (page || 'items') as BookshelfEntity
  const settings = useUserSettings((s) => s.settings)
  const sizeMultiplier = settings.bookshelfCoverSize / 120
  const bookshelfViewSetting = useSession((s) => s.serverSettings?.bookshelfView)
  const bookshelfView = bookshelfViewSetting === undefined || isNaN(bookshelfViewSetting) ? Constants.BookshelfView.STANDARD : bookshelfViewSetting
  const sortingIgnorePrefix = useSession((s) => !!s.serverSettings?.sortingIgnorePrefix)
  const userIsAdminOrUp = useSession((s) => isAdminOrUp(s.user))
  const currentLibraryId = useLibraryStore((s) => s.currentLibraryId) ?? ''
  const currentLibrary = useCurrentLibrary()
  const isPodcast = currentLibrary?.mediaType === 'podcast'
  const streamLibraryItem = usePlayerStore((s) => s.streamLibraryItem)
  const isAlternativeBookshelfView = bookshelfView === Constants.BookshelfView.DETAIL

  const bookshelfRef = useRef<HTMLDivElement>(null)
  const st = useRef<Engine>(newEngine()).current
  const [, rerender] = useReducer((x: number) => x + 1, 0)
  const live = useRef({ entityName, settings, seriesId, isPodcast, sizeMultiplier, isAlternativeBookshelfView, currentLibraryId, navigate, pageKey: page })
  live.current = { entityName, settings, seriesId, isPodcast, sizeMultiplier, isAlternativeBookshelfView, currentLibraryId, navigate, pageKey: page }

  // Legacy `cardsHelpers.setCardSize`: a hidden dummy card is measured through ResizeObserver
  const [measureKey, setMeasureKey] = useState(0)
  const measureRef = useRef<HTMLDivElement>(null)
  const measureDone = useRef<(() => void) | null>(null)
  const setCardSize = () =>
    new Promise<void>((resolve) => {
      measureDone.current = resolve
      setMeasureKey((k) => k + 1)
    })
  useLayoutEffect(() => {
    const el = measureRef.current
    if (!measureKey || !el) return
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const box = entry.borderBoxSize[0]
        // Legacy waited for a non-zero width
        if (!box?.inlineSize) continue
        st.card = { cardWidth: box.inlineSize, cardHeight: box.blockSize, coverHeight: 192 * live.current.sizeMultiplier }
        observer.disconnect()
        setMeasureKey(0)
        measureDone.current?.()
        measureDone.current = null
      }
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [measureKey, st])

  const buildSearchParams = () => {
    const L = live.current
    return buildBookshelfQuery(L.entityName, L.settings, { seriesId: L.seriesId, isPodcast: L.isPodcast })
  }

  const setTotal = (total: number) => useBookshelfTotal.setState({ total })

  const updatePagesLoaded = () => {
    const numPages = Math.ceil(st.total / st.booksPerFetch)
    st.pagesLoaded = {}
    for (let p = 0; p < numPages; p++) {
      const numEntities = Math.min(st.total - p * st.booksPerFetch, st.booksPerFetch)
      st.pagesLoaded[p] = Promise.resolve()
      for (let i = 0; i < numEntities; i++) {
        if (!st.entities[p * st.booksPerFetch + i]) {
          delete st.pagesLoaded[p]
          break
        }
      }
    }
  }

  const initSizeData = () => {
    const el = bookshelfRef.current
    if (!el) {
      console.error('Failed to init size data')
      return
    }
    const L = live.current
    const layout = computeShelfLayout({ bookshelfWidth: el.clientWidth, viewportHeight: el.clientHeight, cardWidth: st.card.cardWidth, cardHeight: st.card.cardHeight, sizeMultiplier: L.sizeMultiplier, isDetailView: L.isAlternativeBookshelfView })
    st.layout = layout
    st.bookshelfHeight = el.clientHeight
    if (layout.booksPerFetch !== st.booksPerFetch) {
      st.booksPerFetch = layout.booksPerFetch
      if (st.total) updatePagesLoaded()
    }
    st.currentBookWidth = st.card.cardWidth
    if (st.total) st.totalShelves = Math.ceil(st.total / layout.entitiesPerShelf)
  }

  const fetchEntities = async (pageNum: number) => {
    const startIndex = pageNum * st.booksPerFetch
    st.isFetching = true
    if (!st.initialized) st.query = buildSearchParams()
    const L = live.current
    const payload = await fetchBookshelfPage(L.currentLibraryId, L.entityName, st.query ?? '', pageNum, st.booksPerFetch)
    st.isFetching = false
    if (st.dead) return
    if (st.pendingReset) {
      st.pendingReset = false
      void resetEntities()
      return
    }
    if (payload) {
      if (!st.initialized) {
        st.initialized = true
        st.total = payload.total
        st.totalShelves = Math.ceil(st.total / (st.layout?.entitiesPerShelf ?? 1))
        st.entities = new Array(st.total)
      }
      payload.results.forEach((result, i) => (st.entities[i + startIndex] = result as Entity))
      setTotal(st.total)
    }
    flushSync(rerender)
  }

  const loadPage = (pageNum: number) => {
    if (!st.pagesLoaded[pageNum]) st.pagesLoaded[pageNum] = fetchEntities(pageNum)
    return st.pagesLoaded[pageNum]
  }

  const mountEntities = (fromIndex: number, toIndex: number) => {
    for (let i = fromIndex; i < toIndex; i++) {
      st.mounted.add(i)
      st.created.add(i)
    }
    rerender()
  }

  const visibleIndices = (scrollTop: number) => getVisibleIndices(scrollTop, st.bookshelfHeight, st.layout?.shelfHeight ?? 1, st.layout?.entitiesPerShelf ?? 1, st.totalShelves, st.total)

  const postScroll = () => {
    const { firstEntityIndex, lastEntityIndex } = visibleIndices(st.currScrollTop)
    for (const i of [...st.mounted]) if (i < firstEntityIndex || i >= lastEntityIndex) st.mounted.delete(i)
    rerender()
  }

  const handleScroll = (scrollTop: number) => {
    st.currScrollTop = scrollTop
    const { firstEntityIndex, lastEntityIndex } = visibleIndices(scrollTop)
    if (firstEntityIndex === st.currFirstEntityIndex && lastEntityIndex === st.currLastEntityIndex) return
    st.currFirstEntityIndex = firstEntityIndex
    st.currLastEntityIndex = lastEntityIndex

    clearTimeout(st.postScrollTimeout)
    const firstPage = Math.floor(firstEntityIndex / st.booksPerFetch)
    const lastPage = Math.floor(lastEntityIndex / st.booksPerFetch)
    Promise.all([loadPage(firstPage), loadPage(lastPage)])
      .then(() => !st.dead && mountEntities(firstEntityIndex, lastEntityIndex))
      .catch((error: unknown) => console.error('Failed to load page', error))
    st.postScrollTimeout = setTimeout(postScroll, 500)
  }

  const firstMount = () => {
    const eps = st.layout?.entitiesPerShelf ?? 1
    return Math.min(st.total, (st.layout?.shelvesPerPage ?? 0) * eps)
  }

  const resetEntities = async (scrollPositionToRestore?: number) => {
    if (st.isFetching) {
      st.pendingReset = true
      return
    }
    st.mounted = new Set()
    st.created = new Set()
    st.pagesLoaded = {}
    st.entities = []
    st.totalShelves = 0
    st.total = 0
    st.initialized = false
    clearBookshelfPages(live.current.currentLibraryId, live.current.entityName)

    initSizeData()
    await loadPage(0)
    if (st.dead) return
    mountEntities(0, firstMount())
    if (scrollPositionToRestore && bookshelfRef.current) bookshelfRef.current.scrollTop = scrollPositionToRestore
  }

  const rebuild = async () => {
    initSizeData()
    const lastBookIndex = Math.min(st.total, st.booksPerFetch)
    st.mounted = new Set()
    st.created = new Set()
    await loadPage(0)
    if (st.dead) return
    if (bookshelfRef.current) bookshelfRef.current.scrollTop = 0
    mountEntities(0, lastBookIndex)
  }

  const executeRebuild = () => {
    clearTimeout(st.resizeTimeout)
    st.resizeTimeout = setTimeout(() => void rebuild(), 200)
  }

  /** Legacy `checkUpdateSearchParams`: mirrors the sort/filter to the URL; true when it changed. */
  const checkUpdateSearchParams = () => {
    const newSearchParams = buildSearchParams()
    let currentQueryString = window.location.search
    if (currentQueryString && currentQueryString.startsWith('?')) currentQueryString = currentQueryString.slice(1)
    if (newSearchParams === '') return false
    if (newSearchParams !== st.query || newSearchParams !== currentQueryString) {
      const newurl = window.location.protocol + '//' + window.location.host + window.location.pathname + '?' + newSearchParams
      // Keeps the router's history state (its entry key) next to legacy's `path`
      window.history.replaceState({ ...window.history.state, path: newurl }, '', newurl)
      st.routeFullPath = currentPath()
      return true
    }
    return false
  }

  const getScrollRate = () => {
    const currentTimestamp = Date.now()
    const timeDelta = currentTimestamp - st.lastTimestamp
    const scrollDelta = st.currScrollTop - st.lastScrollTop
    const scrollRate = Math.abs(scrollDelta) / (timeDelta || 1)
    st.lastScrollTop = st.currScrollTop
    st.lastTimestamp = currentTimestamp
    return scrollRate
  }

  const onScroll = (e: UIEvent<HTMLDivElement>) => {
    clearTimeout(st.scrollTimeout)
    const { scrollTop } = e.currentTarget
    if (getScrollRate() > 5) {
      st.scrollTimeout = setTimeout(() => handleScroll(scrollTop), 25)
      return
    }
    handleScroll(scrollTop)
  }

  // Mount: measure a card, size the shelves, load page 0 and go back to the last scroll position of this page
  useEffect(() => {
    st.routeFullPath = currentPath()
    clearBookshelfPages(live.current.currentLibraryId, live.current.entityName)
    const init = async () => {
      await setCardSize()
      if (st.dead) return
      initSizeData()
      checkUpdateSearchParams()
      await loadPage(0)
      if (st.dead) return
      flushSync(() => mountEntities(0, firstMount()))
      const scrollData = useUiStore.getState().lastBookshelfScrollData[live.current.pageKey]
      if (scrollData && bookshelfRef.current && scrollData.path === st.routeFullPath) bookshelfRef.current.scrollTop = scrollData.scrollTop
    }
    void init()
    const windowResize = () => executeRebuild()
    window.addEventListener('resize', windowResize)
    return () => {
      st.dead = true
      window.removeEventListener('resize', windowResize)
      clearTimeout(st.scrollTimeout)
      clearTimeout(st.postScrollTimeout)
      clearTimeout(st.resizeTimeout)
    }
    // Runs once per mount like legacy `mounted`; the page remounts on a path change (keyed by the route)
  }, [])

  // Legacy `beforeDestroy`: runs before the element leaves the DOM so its scrollTop is still readable
  useLayoutEffect(() => {
    const el = bookshelfRef.current
    return () => useUiStore.getState().setLastBookshelfScrollData(live.current.pageKey, { scrollTop: el?.scrollTop || 0, path: st.routeFullPath })
  }, [st])

  // Legacy `user-settings` bus event: every settings change re-measures, then resets or rebuilds
  const settingsSeen = useRef(settings)
  useEffect(() => {
    if (settingsSeen.current === settings) return
    settingsSeen.current = settings
    void (async () => {
      await setCardSize()
      if (st.dead) return
      if (checkUpdateSearchParams()) void resetEntities()
      // Legacy compares the cover size setting to the card's pixel width, so square covers rebuild on any change (kept)
      else if (settings.bookshelfCoverSize !== st.currentBookWidth) void rebuild()
    })()
  }, [settings])

  // Legacy `$route.query.filter` watcher (a query-only navigation keeps this page mounted)
  const routeFilter = useRouterState({ select: (s) => (s.location.search as Record<string, string | undefined>).filter })
  const routeFilterSeen = useRef(routeFilter)
  useEffect(() => {
    if (routeFilterSeen.current === routeFilter) return
    routeFilterSeen.current = routeFilter
    const filterBy = useUserSettings.getState().settings.filterBy
    if (routeFilter && routeFilter !== filterBy) updateUserSettings({ filterBy: routeFilter })
    else if (!routeFilter && filterBy) updateUserSettings({ filterBy: 'all' })
  }, [routeFilter])

  // Legacy `updateBookSelectionMode(false)`: leaving selection mode forgets the shift-click anchor
  const selectionEmpty = useUiStore((s) => s.selectedMediaItems.length === 0)
  useEffect(() => {
    if (selectionEmpty) st.lastItemIndexSelected = -1
  }, [selectionEmpty, st])

  const isItems = () => live.current.entityName === 'items' || live.current.entityName === 'series-books'
  const indexOfId = (id: string) => st.entities.findIndex((ent) => ent && (ent as WithId).id === id)

  const editEntity = (entity: Entity, tab: EditItemTab = 'details') => {
    const ui = useUiStore.getState()
    const name = live.current.entityName
    if (isItems()) {
      ui.setBookshelfBookIds(st.entities.map((e) => (e as WithId | undefined)?.id ?? ''))
      ui.openGlobalModal({ kind: 'editItem', libraryItem: entity as LibraryItem, tab: tab || 'details' })
    } else if (name === 'collections') ui.openGlobalModal({ kind: 'editCollection', collection: entity as Collection })
    else if (name === 'playlists') ui.openGlobalModal({ kind: 'editPlaylist', playlist: entity as Playlist })
    else if (name === 'authors') ui.openGlobalModal({ kind: 'editAuthor', author: entity as Author })
  }

  const mediaItemOf = (e: ShelfLibraryItem) => {
    const media = e.media as { audioFile?: unknown; numTracks?: number; tracks?: unknown[] }
    return { id: e.id, mediaType: e.mediaType, hasTracks: e.mediaType === 'podcast' || media.audioFile || media.numTracks || (media.tracks && media.tracks.length) } as { id: string; mediaType: 'book' | 'podcast'; hasTracks?: boolean }
  }

  const selectEntity = ({ entity, shiftKey }: { entity: ShelfLibraryItem; shiftKey: boolean }) => {
    if (!isItems()) return
    const ui = useUiStore.getState()
    const isSelected = (id: string) => useUiStore.getState().selectedMediaItems.some((i) => i.id === id)
    const indexOf = indexOfId(entity.id)
    const lastLastItemIndexSelected = st.lastItemIndexSelected
    st.lastItemIndexSelected = isSelected(entity.id) ? -1 : indexOf

    if (shiftKey && lastLastItemIndexSelected >= 0) {
      const loopStart = Math.min(indexOf, lastLastItemIndexSelected)
      const loopEnd = Math.max(indexOf, lastLastItemIndexSelected)
      // If any item in the range is not selected then select all, otherwise unselect all
      let isSelecting = false
      for (let i = loopStart; i <= loopEnd; i++) {
        const thisEntity = st.entities[i] as ShelfLibraryItem | undefined
        if (thisEntity && !thisEntity.collapsedSeries && !isSelected(thisEntity.id)) {
          isSelecting = true
          break
        }
      }
      if (isSelecting) st.lastItemIndexSelected = indexOf
      for (let i = loopStart; i <= loopEnd; i++) {
        const thisEntity = st.entities[i] as ShelfLibraryItem | undefined
        if (thisEntity?.collapsedSeries) {
          console.warn('Ignoring collapsed series')
          continue
        }
        // Legacy changed only the cards created since the last reset or rebuild (scrolled-away cards included)
        if (thisEntity && st.created.has(i)) ui.setMediaItemSelected(mediaItemOf(thisEntity), isSelecting)
        else console.error('Invalid entity index', i)
      }
    } else {
      ui.toggleMediaItemSelected(mediaItemOf(entity))
    }
  }

  const replaceEntity = (entity: WithId) => {
    const indexOf = indexOfId(entity.id)
    if (indexOf < 0) return
    st.entities[indexOf] = entity as Entity
    rerender()
  }

  const removeEntity = (entity: WithId) => {
    if (indexOfId(entity.id) < 0) return false
    st.entities = st.entities.filter((ent) => (ent as WithId | undefined)?.id !== entity.id)
    st.total--
    setTotal(st.total)
    executeRebuild()
    return true
  }

  const libraryItemUpdated = (libraryItem: LibraryItem) => {
    if (!isItems()) return
    const indexOf = indexOfId(libraryItem.id)
    if (indexOf < 0) return
    if (live.current.entityName === 'items' && live.current.settings.orderBy === 'media.metadata.title') {
      const curTitle = (st.entities[indexOf] as LibraryItem).media.metadata?.title
      if (curTitle != libraryItem.media.metadata?.title) {
        console.log('Title changed. Re-sorting...')
        void resetEntities(st.currScrollTop)
        return
      }
    }
    replaceEntity(libraryItem)
  }

  const shareChanged = (share: MediaItemShare, mediaItemShare: MediaItemShare | null) => {
    if (!isItems()) return
    const indexOf = st.entities.findIndex((ent) => (ent as LibraryItem | undefined)?.media?.id === share.mediaItemId)
    // Legacy updated only a card created since the last reset or rebuild (it keeps the share when it remounts)
    if (indexOf >= 0 && st.created.has(indexOf)) replaceEntity({ ...(st.entities[indexOf] as ShelfLibraryItem), mediaItemShare } as ShelfLibraryItem)
  }

  const ifEntity = (name: BookshelfEntity, fn: () => void) => live.current.entityName === name && fn()

  useSocketEvent('item_updated', libraryItemUpdated)
  useSocketEvent('item_added', () => void resetEntities())
  useSocketEvent('item_removed', (libraryItem) => {
    if (isItems()) removeEntity(libraryItem)
    // Legacy `routeToBookshelfIfLastIssueRemoved`
    const filter = (window.location.search && new URLSearchParams(window.location.search).get('filter')) || null
    if (st.total === 0 && filter === 'issues') {
      console.log('Last issue removed. Redirecting to library bookshelf')
      void live.current.navigate({ to: `/library/${live.current.currentLibraryId}/bookshelf` })
      void ensureLibrary(live.current.currentLibraryId)
    }
  })
  useSocketEvent('items_updated', (items) => items.forEach(libraryItemUpdated))
  useSocketEvent('items_added', () => void resetEntities())
  useSocketEvent('collection_added', () => ifEntity('collections', () => void resetEntities()))
  useSocketEvent('collection_updated', (c) => ifEntity('collections', () => replaceEntity(c)))
  useSocketEvent('collection_removed', (c) => ifEntity('collections', () => removeEntity(c)))
  useSocketEvent('playlist_added', () => ifEntity('playlists', () => void resetEntities()))
  useSocketEvent('playlist_updated', (p) => ifEntity('playlists', () => replaceEntity(p)))
  useSocketEvent('playlist_removed', (p) => ifEntity('playlists', () => removeEntity(p)))
  useSocketEvent('author_added', () => ifEntity('authors', () => void resetEntities()))
  useSocketEvent('author_updated', (a) => ifEntity('authors', () => replaceEntity(a)))
  useSocketEvent('author_removed', (a) => ifEntity('authors', () => removeEntity(a)))
  useSocketEvent('share_open', (share) => shareChanged(share, share))
  useSocketEvent('share_closed', (share) => shareChanged(share, null))

  // Shelf geometry (legacy computed values)
  const layout = st.layout
  const { cardWidth, coverHeight } = st.card
  const entitiesPerShelf = layout?.entitiesPerShelf ?? 1
  const shelfHeight = st.card.cardHeight + (16 + (isAlternativeBookshelfView ? 0 : 24)) * sizeMultiplier
  const totalEntityCardWidth = cardWidth + 24 * sizeMultiplier
  const entityTransform = (entityIndex: number) => `translate3d(${(entityIndex - 1) * totalEntityCardWidth + (layout?.marginLeft ?? 0)}px, ${16 * sizeMultiplier}px, 0px)`
  const entitiesInShelf = (shelf: number) => (shelf == st.totalShelves ? st.total % entitiesPerShelf || entitiesPerShelf : entitiesPerShelf)

  const virtualizer = useVirtualizer({ count: st.totalShelves, getScrollElement: () => bookshelfRef.current, estimateSize: () => shelfHeight, overscan: 2 })
  useLayoutEffect(() => virtualizer.measure(), [virtualizer, shelfHeight])
  const rows = virtualizer.getVirtualItems()

  const filterBy = settings.filterBy
  const hasFilter = !!filterBy && filterBy !== 'all'
  const filterKey = filterBy ? filterBy.split('.')[0] : ''
  const filterName = filterKey.slice(0, 1).toUpperCase() + filterKey.slice(1)
  const filterValue = filterBy?.includes('.') ? decode(filterBy.split('.')[1]) : ''
  let emptyMessage = strings.MessageNoResults
  if (page === 'series') emptyMessage = strings.MessageBookshelfNoSeries
  else if (page === 'collections') emptyMessage = strings.MessageBookshelfNoCollections
  else if (page === 'playlists') emptyMessage = strings.MessageNoUserPlaylists
  else if (page === 'authors') emptyMessage = strings.MessageNoAuthors
  else if (hasFilter) emptyMessage = filterName === 'Issues' ? strings.MessageNoIssues : filterName === 'Feed-open' ? strings.MessageBookshelfNoRSSFeeds : getString('MessageBookshelfNoResultsForFilter', [filterName, filterValue])
  const emptyMessageHelp = page === 'collections' ? strings.MessageBookshelfNoCollectionsHelp : page === 'playlists' ? strings.MessageNoUserPlaylistsHelp : ''

  const cardProps = { bookshelfView, sortingIgnorePrefix }
  const renderCard = (index: number, entity: Entity, dummy = false) => {
    const style = dummy ? undefined : { transform: entityTransform((index % entitiesPerShelf) + 1) }
    const className = dummy ? 'relative' : 'top-0 left-0'
    switch (entityName) {
      case 'series':
        return <LazySeriesCard key={index} index={index} seriesMount={entity as ShelfSeries} orderBy={settings.seriesSortBy} {...cardProps} className={className} style={style} />
      case 'collections':
        return <LazyCollectionCard key={index} index={index} collectionMount={entity as Collection} bookshelfView={bookshelfView} className={className} style={style} onEdit={editEntity} />
      case 'playlists':
        return <LazyPlaylistCard key={index} index={index} playlistMount={entity as Playlist} bookshelfView={bookshelfView} className={className} style={style} onEdit={editEntity} />
      case 'authors':
        return <AuthorCard key={index} author={entity as Author} className={dummy ? 'relative' : 'absolute top-0 left-0 z-10'} style={style} onEdit={editEntity} />
      default:
        // Legacy `mountEntityCard` / `setCardSize`: filter and sort only for the library items, not `series-books`
        return <LazyBookCard key={index} index={index} bookMount={entity as ShelfLibraryItem} fromBookshelf {...cardProps} filterBy={entityName === 'items' ? settings.filterBy : undefined} orderBy={entityName === 'items' ? settings.orderBy : undefined} className={className} style={style} onEdit={editEntity} onSelect={selectEntity} />
    }
  }

  return (
    <div id="bookshelf" ref={bookshelfRef} className="w-full overflow-y-auto" style={{ fontSize: sizeMultiplier + 'rem' }} onScroll={onScroll}>
      {measureKey > 0 && (
        <div ref={measureRef} key={measureKey} data-testid="bookshelf-dummy" aria-hidden="true" style={{ position: 'absolute', visibility: 'hidden', display: 'inline-block' }}>
          {renderCard(-1, null as unknown as Entity, true)}
        </div>
      )}

      <div style={{ height: virtualizer.getTotalSize() + 'px', paddingTop: (rows[0]?.start ?? 0) + 'px', boxSizing: 'border-box' }}>
        {rows.map((row) => {
          const shelf = row.index + 1
          const first = row.index * entitiesPerShelf
          const indexes = Array.from({ length: entitiesInShelf(shelf) }, (_, i) => first + i)
          return (
            <div key={shelf} id={`shelf-${row.index}`} className={cn('w-full px-4e sm:px-8e relative', !isAlternativeBookshelfView && 'bookshelfRow')} style={{ height: shelfHeight + 'px' }}>
              {/* Card skeletons */}
              {indexes.map((_, i) => (
                <div key={`s${i}`} className="w-full h-full absolute rounded-sm z-5 top-0 left-0 bg-primary box-shadow-book" style={{ transform: entityTransform(i + 1), width: cardWidth + 'px', height: coverHeight + 'px' }} />
              ))}
              {indexes.map((index) => (st.mounted.has(index) && st.entities[index] ? renderCard(index, st.entities[index]) : null))}
              {!isAlternativeBookshelfView && <div className="bookshelfDivider w-full absolute bottom-0 left-0 right-0 z-20 h-6e" />}
            </div>
          )
        })}
      </div>

      {st.initialized && !st.totalShelves && !hasFilter && entityName === 'items' ? (
        <EmptyLibrary libraryId={currentLibraryId} libraryName={currentLibrary?.name ?? ''} userIsAdminOrUp={userIsAdminOrUp} />
      ) : !st.totalShelves && st.initialized ? (
        <div className="w-full py-16">
          <p className="text-xl text-center">{emptyMessage}</p>
          {(entityName === 'collections' || entityName === 'playlists') && (
            <div className="flex justify-center mt-4">
              {emptyMessageHelp}
              <Tooltip html text={strings.LabelClickForMoreInfo} className="inline-flex ml-2">
                <a href="https://audiobookshelf.org/docs/documentation/libraries/common-content/playlists" target="_blank" rel="noreferrer" className="inline-flex">
                  <span className="material-symbols text-xl w-5 text-gray-200">help_outline</span>
                </a>
              </Tooltip>
            </div>
          )}
          {/* Clear filter only available on Library bookshelf */}
          {entityName === 'items' && (
            <div className="flex justify-center mt-2">
              {hasFilter && (
                <Btn color="bg-primary" onClick={() => updateUserSettings({ filterBy: 'all' })}>
                  {strings.ButtonClearFilter}
                </Btn>
              )}
            </div>
          )}
        </div>
      ) : null}

      <CoverSizeWidget className="fixed right-4 z-50" style={{ bottom: streamLibraryItem ? '181px' : '16px' }} />
    </div>
  )
}

/** Legacy empty-library block: scanner settings and a scan button for admins. */
export function EmptyLibrary({ libraryId, libraryName, userIsAdminOrUp }: { libraryId: string; libraryName: string; userIsAdminOrUp: boolean }) {
  const strings = useStrings()
  // Legacy read the tasks store (loaded by the layout): watch the cached list, never fetch it from here
  const tasks = useQuery<TasksResponse>({ queryKey: qk.tasks(), queryFn: skipToken }).data?.tasks ?? []
  // Legacy `tasks/getRunningLibraryScanTask`
  const isScanningLibrary = tasks.some((t) => ['library-scan', 'library-match-all'].includes(t.action) && t.data?.libraryId === libraryId && !t.isFinished)
  const [tempIsScanning, setTempIsScanning] = useState(false)
  const scan = () => {
    setTempIsScanning(true)
    requestLibraryScan(libraryId)
      .catch((error: unknown) => {
        console.error('Failed to start scan', error)
        toast.error(strings.ToastLibraryScanFailedToStart)
      })
      .finally(() => setTempIsScanning(false))
  }
  return (
    <div className="w-full flex flex-col items-center justify-center py-12">
      <p className="text-center text-2xl mb-4 py-4">{getString('MessageXLibraryIsEmpty', [libraryName])}</p>
      {userIsAdminOrUp && (
        <div className="flex">
          <Btn to="/config" color="bg-primary" className="w-52 mr-2">
            {strings.ButtonConfigureScanner}
          </Btn>
          <Btn color="bg-success" className="w-52" loading={isScanningLibrary || tempIsScanning} onClick={scan}>
            {strings.ButtonScanLibrary}
          </Btn>
        </div>
      )}
    </div>
  )
}
