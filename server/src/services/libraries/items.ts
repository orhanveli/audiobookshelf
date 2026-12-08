import { and, eq, sql } from 'drizzle-orm'
import { checkCanAccessLibraryItem } from '../../auth/item-access'
import type { Db } from '../../db'
import { bookSeries, books, libraryItems, series, type UserRow } from '../../db/schema'
import { logger } from '../../lib/logger'
import { getTitlePrefixAtEnd, sortingPrefixes } from '../../lib/sorting'
import { feedToOldJSONMinified } from '../../serializers/feed'
import { libraryItemToOldJSONMinified } from '../../serializers/library-item'
import { isPodcastMedia, loadMedia, type BookExpanded, type LibraryItemExpanded } from '../library-items'
import type { LibraryWithFolders } from '../libraries'
import type { SettingsService } from '../settings'
import type { ShareRegistry } from '../share-registry'
import { parseFilterBy } from '../queries/library-filters'
import { getFilteredLibraryItems, type FilteredLibraryItem } from '../queries/library-items-book-filters'
import { getFilteredPodcastLibraryItems } from '../queries/library-items-podcast-filters'
import type { AuthedUser } from '../tokens'

/** Legacy's `payload` of `GET /libraries/:id/items`, as `getByFilterAndSort` reads it. */
export interface ItemListOptions {
  filterBy?: string
  sortBy?: string
  sortDesc: boolean
  limit: number
  offset: number
  minified: boolean
  collapseseries: boolean
  include: string[]
}

const VALID_COLLAPSE_SUBSERIES_SORTS = new Set(['addedAt', 'size', 'birthtimeMs', 'mtimeMs', 'media.duration', 'media.metadata.publishedYear', 'media.metadata.authorName', 'media.metadata.authorNameLF', 'media.metadata.title', 'sequence', 'progress', 'progress.createdAt', 'progress.finishedAt', 'random'])
// Legacy `createNewSortInstance({ comparer: new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare })`.
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const naturalCompare = (a: unknown, b: unknown) => collator.compare(a as string, b as string)
type Sorter<T> = { dir: 1 | -1; by: (item: T) => unknown }

/** fast-sort's `by([...])` with the natural comparer: the next sorter breaks a tie (or two nulls); stable. */
function sortBySorters<T>(list: T[], sorters: Sorter<T>[]): T[] {
  return [...list].sort((a, b) => {
    for (const { dir, by } of sorters) {
      const va = by(a)
      const vb = by(b)
      const eq = naturalCompare(va, vb) * dir
      if (eq !== 0 && !(va == null && vb == null)) return eq
    }
    return 0
  })
}

type Collapsible = { item: LibraryItemExpanded & { media: BookExpanded }; collapsedSeries?: CollapsedSubseries }
interface CollapsedSubseries {
  id: string
  name: string | null
  nameIgnorePrefix: string | null | undefined
  books: Array<{ id: string; sequence: string | null; duration: number; filterSeriesSequence?: string | null }>
}

/** The parts of legacy's `libraryItemModel.getByFilterAndSort` and `libraryHelpers.handleCollapseSubseries` behind `GET /libraries/:id/items`. */
export class LibraryItemListService {
  private readonly db: Db
  private readonly settings: SettingsService
  private readonly shares: ShareRegistry

  constructor({ db, settings, shares }: { db: Db; settings: SettingsService; shares: ShareRegistry }) {
    this.db = db
    this.settings = settings
    this.shares = shares
  }

  /** Legacy `LibraryItem.getByFilterAndSort` over `libraryFilters.getFilteredLibraryItems`. */
  async getByFilterAndSort(library: LibraryWithFolders, user: AuthedUser, opts: ItemListOptions): Promise<{ libraryItems: unknown[]; count: number }> {
    const { filterGroup, filterValue } = parseFilterBy(opts.filterBy)
    const sortBy = opts.sortBy ?? null
    const settings = { sortingIgnorePrefix: this.settings.serverSettings.sortingIgnorePrefix }
    const { libraryItems: found, count } =
      library.mediaType === 'book'
        ? await getFilteredLibraryItems(this.db, library.id, user, filterGroup, filterValue, sortBy, opts.sortDesc, opts.collapseseries, opts.include, opts.limit, opts.offset, false, settings)
        : await getFilteredPodcastLibraryItems(this.db, library.id, user, filterGroup, filterValue, sortBy, opts.sortDesc, opts.include, opts.limit, opts.offset, settings)
    const includeShare = (user.type === 'admin' || user.type === 'root') && opts.include.includes('share')
    return { libraryItems: found.map((li) => this.toListJSON(li, includeShare)), count }
  }

  private toListJSON(li: FilteredLibraryItem, includeShare: boolean) {
    const json: Record<string, any> = libraryItemToOldJSONMinified(li)
    if (li.collapsedSeries) json.collapsedSeries = li.collapsedSeries
    if (li.series) json.media.metadata.series = li.series
    if (li.rssFeed) json.rssFeed = feedToOldJSONMinified(li.rssFeed)
    if (isPodcastMedia(li.media)) {
      // Legacy never loads the episodes here: the count is the column, the size the item's.
      json.media.numEpisodes = li.media.numEpisodes || 0
      json.media.size = li.size || undefined
    }
    if (li.numEpisodesIncomplete) json.numEpisodesIncomplete = li.numEpisodesIncomplete
    if (includeShare) {
      const share = this.shares.findByMediaItemId(li.mediaId!)
      if (share) json.mediaItemShare = share
    }
    return json
  }

  /** Legacy `libraryHelpers.handleCollapseSubseries`: the filtered series' books, sub-series collapsed, sorted and paged in memory. `sortBy` comes back undefined when invalid. */
  async handleCollapseSubseries(opts: ItemListOptions, page: number, seriesId: string, user: UserRow, library: LibraryWithFolders): Promise<{ results: unknown[]; total: number; sortBy: string | undefined }> {
    let sortBy = opts.sortBy
    if (sortBy && !VALID_COLLAPSE_SUBSERIES_SORTS.has(sortBy)) {
      logger.warn(`[libraryHelpers] Invalid "sort" query string "${sortBy}"`)
      sortBy = undefined
    }
    const links = await this.db.select({ item: libraryItems, bookId: books.id }).from(bookSeries).innerJoin(books, eq(books.id, bookSeries.bookId)).innerJoin(libraryItems, and(eq(libraryItems.mediaId, books.id), eq(libraryItems.mediaType, 'book'))).where(eq(bookSeries.seriesId, seriesId)).orderBy(sql`${bookSeries}.rowid`)
    const exists = (await this.db.select({ id: series.id }).from(series).where(eq(series.id, seriesId)).limit(1))[0]
    if (!exists) return { results: [], total: 0, sortBy }
    let total = links.length
    const media = await loadMedia(this.db, links.map((l) => l.item))
    let items = links.flatMap((l) => {
      const loaded = media.get(l.item.id)
      return loaded ? [{ ...l.item, media: loaded.media as BookExpanded }] : []
    })
    items = items.filter((li) => checkCanAccessLibraryItem(user, li))

    let entries: Collapsible[] = items.map((item) => ({ item }))
    const collapsed = this.collapseBookSeries(items, seriesId, !!library.settings?.hideSingleBookSeries)
    if (!(collapsed.length === 1 && collapsed[0]!.collapsedSeries)) {
      entries = collapsed
      total = entries.length
    }

    const ignorePrefix = this.settings.serverSettings.sortingIgnorePrefix
    const dir = opts.sortDesc ? -1 : 1
    const titleOf = (e: Collapsible) => (ignorePrefix ? e.collapsedSeries?.nameIgnorePrefix || titleIgnorePrefixOf(e.item.media) : e.collapsedSeries?.name || e.item.media.title)
    const filteredSeriesOf = (e: Collapsible) => e.item.media.series.find((s) => s.id === seriesId)!
    let sorters: Sorter<Collapsible>[]
    if (!sortBy || sortBy === 'sequence') {
      sorters = [{ dir, by: (e) => filteredSeriesOf(e).bookSeries.sequence }, { dir, by: titleOf }]
    } else {
      sorters = []
      // Collapsed series go to the end, alphabetically, unless sorting by title.
      if (sortBy !== 'media.metadata.title') sorters.push({ dir: 1, by: (e) => (e.collapsedSeries ? (ignorePrefix ? e.collapsedSeries.nameIgnorePrefix : e.collapsedSeries.name) : '') })
      const key = sortBy
      sorters.push({
        dir,
        by: (e) => {
          if (key === 'media.metadata.title') return titleOf(e)
          if (key === 'media.metadata.authorName') return e.item.authorNamesFirstLast ?? ''
          if (key === 'media.metadata.authorNameLF') return e.item.authorNamesLastFirst ?? ''
          return (key.split('.').reduce((a: any, b) => a?.[b], e.item) ?? '') as unknown
        }
      })
    }
    entries = sortBySorters(entries, sorters)
    if (opts.limit) entries = entries.slice(page * opts.limit, page * opts.limit + opts.limit)

    const results = entries.map((e) => {
      const filtered = filteredSeriesOf(e)
      const json: Record<string, any> = libraryItemToOldJSONMinified(e.item)
      json.media.metadata.series = { id: filtered.id, name: filtered.name, sequence: filtered.bookSeries.sequence }
      if (e.collapsedSeries) {
        const cs = e.collapsedSeries
        json.collapsedSeries = {
          id: cs.id,
          name: cs.name,
          nameIgnorePrefix: cs.nameIgnorePrefix,
          libraryItemIds: cs.books.map((b) => b.id),
          numBooks: cs.books.length,
          seriesSequenceList: sequenceRanges(cs.books.filter((b) => b.filterSeriesSequence).map((b) => b.filterSeriesSequence!))
        }
      }
      return json
    })
    return { results, total, sortBy }
  }

  /** Legacy `libraryHelpers.collapseBookSeries` / `getSeriesFromBooks`: books in other series collapse into the first of each; the filtered series itself does not. */
  private collapseBookSeries(items: Array<LibraryItemExpanded & { media: BookExpanded }>, filterSeries: string, hideSingleBookSeries: boolean): Collapsible[] {
    const bySeries = new Map<string, CollapsedSubseries>()
    for (const item of items) {
      for (const link of item.media.series) {
        const entry = { id: item.id, sequence: link.bookSeries.sequence, duration: Number(item.media.duration), filterSeriesSequence: item.media.series.find((s) => s.id === filterSeries)?.bookSeries.sequence }
        const existing = bySeries.get(link.id)
        if (existing) existing.books.push(entry)
        else bySeries.set(link.id, { id: link.id, name: link.name, nameIgnorePrefix: getTitlePrefixAtEnd(link.name, sortingPrefixes()), books: [entry] })
      }
    }
    let seriesObjects = [...bySeries.values()]
    if (hideSingleBookSeries) seriesObjects = seriesObjects.filter((s) => s.books.length > 1)
    for (const s of seriesObjects) s.books = sortBySorters(s.books, [{ dir: 1, by: (b) => b.sequence }])
    seriesObjects = seriesObjects.filter((s) => s.id !== filterSeries)

    const result: Collapsible[] = []
    for (const item of items) {
      for (const s of seriesObjects.filter((s) => s.books[0]!.id === item.id)) result.push({ item, collapsedSeries: s })
      if (!seriesObjects.some((s) => s.books.some((b) => b.id === item.id))) result.push({ item })
    }
    return result
  }
}

const titleIgnorePrefixOf = (book: BookExpanded) => book.titleIgnorePrefix

/** Legacy: the sequences the collapsed series covers, consecutive whole numbers as `a-b` ranges. */
function sequenceRanges(sequences: string[]): string {
  const sorted = sortBySorters(sequences, [{ dir: 1, by: (s) => s }])
  const ranges: Array<{ start: string | number; end: string | number; isNumber: boolean }> = []
  for (const raw of sorted) {
    const isNumber = /^(\d+|\d+\.\d*|\d*\.\d+)$/.test(raw)
    const current: string | number = isNumber ? parseFloat(raw) : raw
    const last = ranges.at(-1)
    if (last && isNumber && last.isNumber && (last.end as number) + 1 == current) last.end = current
    else ranges.push({ start: current, end: current, isNumber })
  }
  return ranges.map((r) => (r.start == r.end ? String(r.start) : `${r.start}-${r.end}`)).join(', ')
}
