import { and, eq, gt, sql } from 'drizzle-orm'
import type { Db } from '../../db'
import { authors, books, libraryItems, podcasts, series } from '../../db/schema'
import { logger } from '../../lib/logger'
import { naturalAsc } from '../../lib/natural-sort'
import type { FilterDataCache, LibraryFilterData } from '../filter-data-cache'

// Legacy `utils/queries/libraryFilters.js`: `decode`, the filter-string split of `getFilteredLibraryItems` (A1.1) and `getFilterData` (A1.2).

/** Legacy `libraryFilters.decode`: filter values travel as `encodeURIComponent(base64(value))`. Null (and a warning) when the percent-encoding is malformed. */
export function decode(text: string): string | null {
  try {
    return Buffer.from(decodeURIComponent(text), 'base64').toString()
  } catch (error) {
    logger.warn(`[libraryFilters] Failed to decode filter value "${text}": ${(error as Error).message}`)
    return null
  }
}

const SEARCH_GROUPS = ['genres', 'tags', 'series', 'authors', 'progress', 'narrators', 'publishers', 'publishedDecades', 'missing', 'languages', 'tracks', 'ebooks']

/** The group and decoded value legacy's `getFilteredLibraryItems` takes from `filterBy`; a filter that is no search group (`issues`, `explicit`, ...) is its own group. */
export function parseFilterBy(filterBy: string | null | undefined): { filterGroup: string | null; filterValue: string | null } {
  if (!filterBy) return { filterGroup: null, filterValue: null }
  const group = SEARCH_GROUPS.find((g) => filterBy.startsWith(`${g}.`))
  return { filterGroup: group || filterBy, filterValue: group ? decode(filterBy.replace(`${group}.`, '')) : null }
}

const FILTER_DATA_TTL_MS = 30 * 60 * 1000

/**
 * Legacy `libraryFilters.getFilterData`: the filter menu data of a library, cached in `cache` for 30 minutes. An expired entry whose
 * library has no row changed since `loadedAt` (and the same counts) is kept and only its `loadedAt` moves; otherwise it is rebuilt.
 */
export async function getFilterData(db: Db, cache: FilterDataCache, mediaType: string, libraryId: string): Promise<LibraryFilterData> {
  const cached = cache.get(libraryId)
  // TODO (legacy): keep cached filter data up to date on updates.
  if (cached && Date.now() - cached.loadedAt < FILTER_DATA_TTL_MS) return cached
  const lastLoadedAt = new Date(cached ? cached.loadedAt : 0)
  const inLibrary = (mediaId: typeof books.id | typeof podcasts.id, mediaType: 'book' | 'podcast', ...extra: Array<ReturnType<typeof gt>>) =>
    and(eq(libraryItems.mediaId, mediaId), eq(libraryItems.libraryId, libraryId), eq(libraryItems.mediaType, mediaType), ...extra)
  const count = async (query: Promise<Array<{ n: number }>>) => (await query)[0]!.n

  const data = { authors: [] as Array<{ id: string; name: string }>, genres: new Set<string>(), tags: new Set<string>(), series: [] as Array<{ id: string; name: string }>, narrators: new Set<string>(), languages: new Set<string>(), publishers: new Set<string>(), publishedDecades: new Set<string>(), bookCount: 0, authorCount: 0, seriesCount: 0, podcastCount: 0, numIssues: 0 }

  if (mediaType === 'podcast') {
    // The count guards the edge case of podcasts deleted without any updatedAt to trigger a reload.
    const podcastCount = await count(db.select({ n: sql<number>`count(*)` }).from(podcasts).innerJoin(libraryItems, inLibrary(podcasts.id, 'podcast')))
    const changed = await count(db.select({ n: sql<number>`count(*)` }).from(podcasts).innerJoin(libraryItems, inLibrary(podcasts.id, 'podcast', gt(libraryItems.updatedAt, lastLoadedAt))).where(gt(podcasts.updatedAt, lastLoadedAt)))
    if (changed === 0 && podcastCount === cached?.podcastCount) {
      cached.loadedAt = Date.now()
      return cached
    }
    for (const podcast of await db.select({ tags: podcasts.tags, genres: podcasts.genres, language: podcasts.language }).from(podcasts).innerJoin(libraryItems, inLibrary(podcasts.id, 'podcast'))) {
      podcast.tags?.forEach((tag) => data.tags.add(tag))
      podcast.genres?.forEach((genre) => data.genres.add(genre))
      if (podcast.language) data.languages.add(podcast.language)
    }
    data.podcastCount = podcastCount
  } else {
    const bookCount = await count(db.select({ n: sql<number>`count(*)` }).from(books).innerJoin(libraryItems, inLibrary(books.id, 'book')))
    const seriesCount = await db.$count(series, eq(series.libraryId, libraryId))
    const authorCount = await db.$count(authors, eq(authors.libraryId, libraryId))
    const changedBooks = await count(db.select({ n: sql<number>`count(*)` }).from(books).innerJoin(libraryItems, inLibrary(books.id, 'book', gt(libraryItems.updatedAt, lastLoadedAt))).where(gt(books.updatedAt, lastLoadedAt)))
    const changedSeries = await db.$count(series, and(eq(series.libraryId, libraryId), gt(series.updatedAt, lastLoadedAt)))
    const changedAuthors = await db.$count(authors, and(eq(authors.libraryId, libraryId), gt(authors.updatedAt, lastLoadedAt)))
    if (changedBooks + changedSeries + changedAuthors === 0 && bookCount === cached?.bookCount && seriesCount === cached.seriesCount && authorCount === cached.authorCount) {
      cached.loadedAt = Date.now()
      return cached
    }
    data.bookCount = bookCount
    data.seriesCount = seriesCount
    data.authorCount = authorCount
    const rows = await db
      .select({ tags: books.tags, genres: books.genres, publisher: books.publisher, publishedYear: books.publishedYear, narrators: books.narrators, language: books.language, isMissing: libraryItems.isMissing, isInvalid: libraryItems.isInvalid })
      .from(books)
      .innerJoin(libraryItems, inLibrary(books.id, 'book'))
    for (const book of rows) {
      if (book.isMissing || book.isInvalid) data.numIssues++
      book.tags?.forEach((tag) => data.tags.add(tag))
      book.genres?.forEach((genre) => data.genres.add(genre))
      book.narrators?.forEach((narrator) => data.narrators.add(narrator))
      if (book.publisher) data.publishers.add(book.publisher)
      // Legacy compares the text as a number (`> 0`, `< 3000`).
      const year = book.publishedYear as unknown as number
      if (book.publishedYear && !isNaN(year) && year > 0 && year < 3000) data.publishedDecades.add((Math.floor(year / 10) * 10).toString())
      if (book.language) data.languages.add(book.language)
    }
    for (const s of await db.select({ id: series.id, name: series.name }).from(series).where(eq(series.libraryId, libraryId))) data.series.push({ id: s.id, name: s.name || 'No Title' })
    for (const a of await db.select({ id: authors.id, name: authors.name }).from(authors).where(eq(authors.libraryId, libraryId))) data.authors.push({ id: a.id, name: a.name! })
  }

  const result: LibraryFilterData = {
    authors: naturalAsc(data.authors, (au) => au.name),
    genres: naturalAsc([...data.genres]),
    tags: naturalAsc([...data.tags]),
    series: naturalAsc(data.series, (se) => se.name),
    narrators: naturalAsc([...data.narrators]),
    languages: naturalAsc([...data.languages]),
    publishers: naturalAsc([...data.publishers]),
    publishedDecades: naturalAsc([...data.publishedDecades]),
    bookCount: data.bookCount,
    authorCount: data.authorCount,
    seriesCount: data.seriesCount,
    podcastCount: data.podcastCount,
    numIssues: data.numIssues,
    loadedAt: Date.now()
  }
  cache.set(libraryId, result)
  return result
}
