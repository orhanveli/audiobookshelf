// Legacy `utils/queries/libraryItemsBookFilters.js`. S6 ported the `series` (by id) and `authors` filter groups with no sort or
// `addedAt`; A1.1 adds every other group, every sort, `collapseseries` and the `rssfeed` / `feed-open` includes, keeping S6's signature.
import { and, countDistinct, eq, gt, gte, inArray, isNotNull, isNull, notInArray, or, sql, type SQL } from 'drizzle-orm'
import type { Db } from '../../db'
import { authors, bookAuthors, books, bookSeries, feeds, libraryItems, mediaItemShares, mediaProgresses, series, type AuthorRow, type SeriesRow, type UserRow } from '../../db/schema'
import { libraryItemToOldJSON, libraryItemToOldJSONExpanded } from '../../serializers/library-item'
import { seriesToOldJSON } from '../../serializers/series'
import { type LibraryItemExpanded } from '../library-items'
import { userPermissionBookWhere } from '../permission-filters'
import { searchAuthors } from './author-filters'
import { NO_LIMIT, assembleItems, contains, loadFirstFeeds, type TextSearch, type CollapsedSeries, type FilteredLibraryItem, type ItemSeriesSequence } from './library-item-filters'

export type { CollapsedSeries, FilteredLibraryItem, ItemSeriesSequence }

/** What legacy reads from `global.ServerSettings`. */
export interface FilterSettings {
  sortingIgnorePrefix: boolean
}

const DAY_MS = 24 * 60 * 60 * 1000
const rowid = (table: object) => sql`${table}.rowid`
/** `x = value`, or `x IS NULL` for a null value: how Sequelize writes `{ x: value }`. */
const eqOrNull = (column: Parameters<typeof eq>[0], value: string | null): SQL => (value === null ? isNull(column) : eq(column, value))

/** What a filter group adds to the query: conditions on the item row (legacy `libraryItemWhere`, part of the join), on the book, and whether it needs the user's progress joined. */
interface BookGroup {
  itemWhere: SQL[]
  where: SQL[]
  progress: boolean
}

/** Legacy `getMediaGroupQuery('progress', value)` (`$mediaProgresses.x$`, a left join, so a book without progress has NULLs). */
function progressConditions(value: string | null): SQL[] {
  const p = mediaProgresses
  switch (value) {
    case 'not-finished':
      return [or(isNull(p.isFinished), eq(p.isFinished, false))!]
    case 'not-started':
      return [or(isNull(p.currentTime), eq(p.currentTime, 0))!, or(isNull(p.ebookProgress), eq(p.ebookProgress, 0))!, or(isNull(p.isFinished), eq(p.isFinished, false))!]
    case 'finished':
      return [eq(p.isFinished, true)]
    case 'in-progress':
      return [or(gt(p.currentTime, 0), gt(p.ebookProgress, 0))!, eq(p.isFinished, false)]
    case 'audio-in-progress':
      return [gt(p.currentTime, 0), eq(p.isFinished, false)]
    case 'ebook-in-progress':
      return [sql`json_array_length(${books.audioFiles}) = 0`, gt(p.ebookProgress, 0), eq(p.isFinished, false)]
    case 'ebook-finished':
      return [sql`json_array_length(${books.audioFiles}) = 0`, eq(p.isFinished, true), isNotNull(books.ebookFile)]
    default:
      return []
  }
}

const hasNoAuthor = sql`NOT EXISTS (SELECT 1 FROM ${bookAuthors} INNER JOIN ${authors} ON ${authors.id} = ${bookAuthors.authorId} WHERE ${bookAuthors.bookId} = ${books.id})`
const hasNoSeries = sql`NOT EXISTS (SELECT 1 FROM ${bookSeries} INNER JOIN ${series} ON ${series.id} = ${bookSeries.seriesId} WHERE ${bookSeries.bookId} = ${books.id})`

/** Legacy `getMediaGroupQuery` plus the `libraryItemWhere` / include side of `getFilteredLibraryItems` for one filter group. */
function bookGroup(group: string | null, value: string | null): BookGroup {
  const result: BookGroup = { itemWhere: [], where: [], progress: false }
  if (!group) return result
  const missingKeys = { asin: books.asin, isbn: books.isbn, subtitle: books.subtitle, publishedYear: books.publishedYear, description: books.description, publisher: books.publisher, language: books.language, cover: books.coverPath }
  const jsonKeys = { genres: books.genres, tags: books.tags, narrators: books.narrators, chapters: books.chapters }
  if (group === 'progress') {
    result.progress = true
    result.where.push(...progressConditions(value))
  } else if (group === 'series' && value === 'no-series') {
    result.where.push(hasNoSeries)
  } else if (group === 'abridged') {
    result.where.push(eq(books.abridged, true))
  } else if (group === 'explicit') {
    result.where.push(eq(books.explicit, true))
  } else if (group === 'genres' || group === 'tags' || group === 'narrators') {
    const column = books[group]
    result.where.push(sql`(SELECT count(*) FROM json_each(${column}) WHERE json_valid(${column}) AND json_each.value = ${value}) >= 1`)
  } else if (group === 'publishers') {
    result.where.push(eqOrNull(books.publisher, value))
  } else if (group === 'languages') {
    result.where.push(eqOrNull(books.language, value))
  } else if (group === 'tracks') {
    const length = sql`json_array_length(${books.audioFiles})`
    result.where.push(value === 'none' ? sql`${length} = 0` : value === 'multi' ? sql`${length} > 1` : sql`${length} = 1`)
  } else if (group === 'ebooks') {
    if (value === 'ebook') result.where.push(isNotNull(books.ebookFile))
    else if (value === 'no-ebook') result.where.push(isNull(books.ebookFile))
    // Legacy's `LIKE` workaround for supplementary files.
    else if (value === 'supplementary') result.itemWhere.push(sql`${libraryItems.libraryFiles} LIKE ${'%"isSupplementary":true%'}`)
    else if (value === 'no-supplementary') result.itemWhere.push(sql`${libraryItems.libraryFiles} NOT LIKE '%"isSupplementary":true%'`)
  } else if (group === 'missing') {
    if (value! in missingKeys) {
      const column = missingKeys[value as keyof typeof missingKeys]
      result.where.push(or(isNull(column), eq(column, ''))!)
    } else if (value! in jsonKeys) {
      const column = jsonKeys[value as keyof typeof jsonKeys]
      result.where.push(or(isNull(column), sql`json_array_length(${column}) = 0`)!)
    } else if (value === 'authors') {
      result.where.push(hasNoAuthor)
    } else if (value === 'series') {
      result.where.push(hasNoSeries)
    }
  } else if (group === 'publishedDecades') {
    const start = parseInt(value!)
    // Legacy would send `BETWEEN NaN AND NaN`, which SQLite rejects (a 500); nothing is in a decade that is not a number.
    result.where.push(Number.isNaN(start) ? sql`1 = 0` : sql`CAST(${books.publishedYear} AS INTEGER) BETWEEN ${start} AND ${parseInt(value!, 10) + 9}`)
  } else if (group === 'feed-open') {
    result.where.push(sql`EXISTS (SELECT 1 FROM ${feeds} WHERE ${feeds.entityId} = ${libraryItems.id} AND ${feeds.entityType} = 'libraryItem')`)
  } else if (group === 'share-open') {
    result.where.push(sql`EXISTS (SELECT 1 FROM ${mediaItemShares} WHERE ${mediaItemShares.mediaItemId} = ${books.id} AND ${mediaItemShares.mediaItemType} = 'book')`)
  } else if (group === 'issues') {
    result.itemWhere.push(or(eq(libraryItems.isMissing, true), eq(libraryItems.isInvalid, true))!)
  } else if (group === 'recent') {
    result.itemWhere.push(gte(libraryItems.createdAt, new Date(Date.now() - 60 * DAY_MS)))
  }
  return result
}

/** Sorts whose key leads one of `libraryItems`' `(libraryId, mediaType, ...)` indexes: SQLite walks it, backwards for DESC, so ties follow the sort's direction. */
const INDEXED_SORTS = new Set(['addedAt', 'size', 'media.metadata.title', 'media.metadata.authorName', 'media.metadata.authorNameLF'])

/**
 * Legacy `getOrder`. Legacy's ORDER BY leaves ties to SQLite's plan; they are pinned here (`libraryItems` row order, in the
 * sort's direction when the sort is an index walk) so a page never changes between requests.
 */
function bookOrder(sortBy: string | null, sortDesc: boolean, collapseseries: boolean, settings: FilterSettings, withTie: boolean): SQL[] {
  const dir = sql.raw(sortDesc ? 'desc' : 'asc')
  const title = () => (settings.sortingIgnorePrefix ? sql`${libraryItems.titleIgnorePrefix} COLLATE NOCASE ${dir}` : sql`${libraryItems.title} COLLATE NOCASE ${dir}`)
  const rowTie = sql`${rowid(libraryItems)} ${INDEXED_SORTS.has(sortBy ?? '') && sortDesc ? sql.raw('desc') : sql.raw('asc')}`
  // The series group's ties are the series link's (`getFilteredLibraryItems`), added by the caller.
  const tie = withTie ? [rowTie] : []
  switch (sortBy) {
    case 'addedAt':
      return [sql`${libraryItems.createdAt} ${dir}`, ...tie]
    case 'size':
      return [sql`${libraryItems.size} ${dir}`, ...tie]
    case 'birthtimeMs':
      return [sql`${libraryItems.birthtime} ${dir}`, ...tie]
    case 'mtimeMs':
      return [sql`${libraryItems.mtime} ${dir}`, ...tie]
    case 'media.duration':
      return [sql`${books.duration} ${dir}`, ...tie]
    case 'media.metadata.publishedYear':
      return [sql`CAST(${books.publishedYear} AS INTEGER) ${dir}`, ...tie]
    case 'media.metadata.authorNameLF':
      return [sql`${libraryItems.authorNamesLastFirst} COLLATE NOCASE ${dir}`, title(), ...tie]
    case 'media.metadata.authorName':
      return [sql`${libraryItems.authorNamesFirstLast} COLLATE NOCASE ${dir}`, title(), ...tie]
    case 'media.metadata.title':
      return [collapseseries ? sql`display_title COLLATE NOCASE ${dir}` : title(), ...tie]
    case 'sequence':
      return [sql`CAST(${bookSeries.sequence} AS FLOAT) ${sql.raw(sortDesc ? 'DESC NULLS FIRST' : 'ASC NULLS LAST')}`]
    case 'progress':
      return [sql`${mediaProgresses.updatedAt} ${dir} NULLS LAST`, ...tie]
    case 'progress.createdAt':
      return [sql`${mediaProgresses.createdAt} ${dir} NULLS LAST`, ...tie]
    case 'progress.finishedAt':
      return [sql`${mediaProgresses.finishedAt} ${dir} NULLS LAST`, ...tie]
    case 'random':
      return [sql`RANDOM()`]
    default:
      return tie
  }
}

/** What `getCollapseSeriesBooksToExclude` decided: the books that vanish behind their series' first book, and that first book's series link. */
interface CollapsePlan {
  booksToExclude: string[]
  bookSeriesToInclude: Array<{ id: string; numBooks: number; libraryItemIds: string[] }>
}

/**
 * Legacy `getCollapseSeriesBooksToExclude`: every series with a matching book, ordered by the sequence of its books; its first book not
 * already shown for an earlier series stands for it, the others are excluded. With the progress and `missing.authors` groups legacy
 * filters the series query by the group alone (no user permission where), so a restricted book can be a series' first book.
 */
async function getCollapseSeriesBooksToExclude(db: Db, libraryId: string, user: UserRow, group: string | null, value: string | null, bookGroupQuery: BookGroup, permissionWhere: SQL | undefined): Promise<CollapsePlan> {
  const conditions: Array<SQL | undefined> = []
  if (group === 'progress') conditions.push(...progressConditions(['not-finished', 'not-started', 'finished', 'in-progress'].includes(value ?? '') ? value : null))
  else if (group === 'missing' && value === 'authors') conditions.push(hasNoAuthor)
  else conditions.push(...bookGroupQuery.where, permissionWhere)
  const itemJoin = and(eq(books.id, libraryItems.mediaId), eq(libraryItems.libraryId, libraryId), eq(libraryItems.mediaType, 'book'), ...bookGroupQuery.itemWhere)
  const base = db
    .select({
      seriesId: series.id,
      bookId: books.id,
      bookSeriesId: bookSeries.id,
      itemId: libraryItems.id,
      numBooks: sql<number>`(SELECT count(*) FROM bookSeries bs WHERE bs.seriesId = ${series.id})`
    })
    .from(series)
    .innerJoin(bookSeries, eq(bookSeries.seriesId, series.id))
    .innerJoin(books, eq(books.id, bookSeries.bookId))
    .innerJoin(libraryItems, itemJoin)
    .$dynamic()
  const query = bookGroupQuery.progress ? base.leftJoin(mediaProgresses, and(eq(books.id, mediaProgresses.mediaItemId), eq(mediaProgresses.userId, user.id))) : base
  const rows = await query.where(and(...conditions)).orderBy(sql`CAST(${bookSeries.sequence} AS FLOAT) ASC NULLS LAST`, rowid(bookSeries))

  const bySeries = new Map<string, { numBooks: number; books: Array<{ bookId: string; bookSeriesId: string; itemId: string }> }>()
  for (const row of rows) {
    const entry = bySeries.get(row.seriesId) ?? { numBooks: row.numBooks, books: [] }
    if (!entry.books.some((b) => b.bookId === row.bookId)) entry.books.push({ bookId: row.bookId, bookSeriesId: row.bookSeriesId, itemId: row.itemId })
    bySeries.set(row.seriesId, entry)
  }
  const booksToInclude: string[] = []
  let booksToExclude: string[] = []
  const bookSeriesToInclude: CollapsePlan['bookSeriesToInclude'] = []
  for (const s of bySeries.values()) {
    let found = false
    for (const book of s.books) {
      if (!found && !booksToInclude.includes(book.bookId)) {
        booksToInclude.push(book.bookId)
        bookSeriesToInclude.push({ id: book.bookSeriesId, numBooks: s.numBooks, libraryItemIds: s.books.map((b) => b.itemId) })
        booksToExclude = booksToExclude.filter((id) => id !== book.bookId)
        found = true
      } else if (!booksToExclude.includes(book.bookId) && !booksToInclude.includes(book.bookId)) {
        booksToExclude.push(book.bookId)
      }
    }
  }
  return { booksToExclude, bookSeriesToInclude }
}

/**
 * Legacy `getFilteredLibraryItems` (`libraryItemsBookFilters.js:402`): the library's books in `filterGroup` that `user` may see,
 * each loaded as `getExpandedById` would, with `count` the total before `limit`/`offset` (`limit` 0 or null: no limit).
 * A book linked twice to the series or author is one item, counted once (legacy's `distinct`, rows folded by book).
 *
 * Legacy's ORDER BY leaves ties to SQLite's plan; they are pinned here to the plan legacy gets on the fixture after its startup
 * ANALYZE: the series group scans `bookSeries` into a sorter (ties in `bookSeries` row order), the other groups walk `libraryItems` in
 * row order (`bookOrder`).
 */
export async function getFilteredLibraryItems(
  db: Db,
  libraryId: string,
  user: UserRow,
  filterGroup: string | null,
  filterValue: string | null,
  sortBy: string | null,
  sortDesc: boolean,
  collapseseries: boolean,
  include: string[],
  limit: number | null,
  offset: number | null,
  isHomePage = false,
  settings: FilterSettings = { sortingIgnorePrefix: false }
): Promise<{ libraryItems: FilteredLibraryItem[]; count: number }> {
  // Legacy never collapses within a series page (its own sub-series TODO); `handleCollapseSubseries` in services/libraries/items.ts covers the rest.
  if (filterGroup === 'series' && collapseseries) collapseseries = false
  if (filterGroup !== 'series' && sortBy === 'sequence') sortBy = 'media.metadata.title'
  const includeRSSFeed = include.includes('rssfeed')

  const group = bookGroup(filterGroup, filterValue)
  const permissionWhere = userPermissionBookWhere(user)
  // Sorting by the user's progress joins it even when the filter is another group.
  const needsProgress = group.progress || (sortBy !== null && ['progress.createdAt', 'progress.finishedAt', 'progress'].includes(sortBy))
  const progressJoin = and(eq(books.id, mediaProgresses.mediaItemId), eq(mediaProgresses.userId, user.id), group.progress && isHomePage ? eq(mediaProgresses.hideFromContinueListening, false) : undefined)

  let collapse: CollapsePlan | null = null
  const where: Array<SQL | undefined> = [...group.where, permissionWhere]
  if (collapseseries) {
    collapse = await getCollapseSeriesBooksToExclude(db, libraryId, user, filterGroup, filterValue, group, permissionWhere)
    if (collapse.booksToExclude.length) where.push(notInArray(books.id, collapse.booksToExclude))
  }
  const itemJoin = and(eq(books.id, libraryItems.mediaId), eq(libraryItems.libraryId, libraryId), eq(libraryItems.mediaType, 'book'), ...group.itemWhere)
  // `series.no-series` is a plain where on the book (`hasNoSeries`), not the series join.
  const bySeries = filterGroup === 'series' && filterValue !== 'no-series'
  const order = bookOrder(sortBy, sortDesc, collapseseries, settings, !bySeries)

  let rows: Array<{ id: string; series?: ItemSeriesSequence }>
  let pagedInSql: { count: number } | null = null
  if (bySeries) {
    // Legacy's secondary sort by sequence (any sort but `sequence`).
    if (sortBy !== 'sequence') order.push(sql`CAST(${bookSeries.sequence} AS FLOAT) ASC NULLS LAST`)
    order.push(sql`${bookSeries}.rowid ASC`)
    const base = db
      .select({ id: libraryItems.id, series: { id: series.id, name: series.name, sequence: bookSeries.sequence } })
      .from(books)
      .innerJoin(libraryItems, itemJoin)
      .innerJoin(bookSeries, eq(books.id, bookSeries.bookId))
      .innerJoin(series, and(eq(series.id, bookSeries.seriesId), eqOrNull(series.id, filterValue)))
      .$dynamic()
    rows = await (needsProgress ? base.leftJoin(mediaProgresses, progressJoin) : base).where(and(...where)).orderBy(...order)
    // Legacy: `sequence: book.series[0].bookSeries?.sequence || null`.
    for (const row of rows) row.series!.sequence ||= null
  } else if (filterGroup === 'authors') {
    const base = db
      .select({ id: libraryItems.id })
      .from(books)
      .innerJoin(libraryItems, itemJoin)
      .innerJoin(bookAuthors, eq(books.id, bookAuthors.bookId))
      .innerJoin(authors, and(eq(authors.id, bookAuthors.authorId), eqOrNull(authors.id, filterValue)))
      .$dynamic()
    rows = await (needsProgress ? base.leftJoin(mediaProgresses, progressJoin) : base).where(and(...where)).orderBy(...order)
  } else {
    const displayTitle = collapse && sql<string>`${displayTitleSql(collapse, settings)}`.as('display_title')
    // One row per item here, so the page is cut in SQL like legacy's `findAll` and the total is a separate count.
    const base = db
      // `display_title` is selected only so the ORDER BY can name it, as legacy's attribute.
      .select({ id: libraryItems.id, ...(displayTitle && { displayTitle }) })
      .from(books)
      .innerJoin(libraryItems, itemJoin)
      .$dynamic()
    const paged = (needsProgress ? base.leftJoin(mediaProgresses, progressJoin) : base).where(and(...where)).orderBy(...order)
    rows = await (limit || offset ? paged.limit(limit || NO_LIMIT).offset(offset ?? 0) : paged)
    const countBase = db.select({ n: countDistinct(libraryItems.id) }).from(books).innerJoin(libraryItems, itemJoin).$dynamic()
    const [counted] = await (needsProgress ? countBase.leftJoin(mediaProgresses, progressJoin) : countBase).where(and(...where))
    pagedInSql = { count: counted?.n ?? 0 }
  }

  // First row per item, in order. Paged already when SQL did it.
  const ids = [...new Set(rows.map((r) => r.id))]
  const seriesOf = new Map(rows.flatMap((r) => (r.series ? [[r.id, r.series] as const] : [])))
  const start = offset ?? 0
  const page = pagedInSql ? ids : ids.slice(start, limit ? start + limit : undefined)
  const feedsByItem = filterGroup === 'feed-open' || includeRSSFeed ? await loadFirstFeeds(db, page) : new Map()
  const items = await assembleItems(db, page, (item) => ({
    ...(seriesOf.has(item.id) ? { series: seriesOf.get(item.id)! } : {}),
    ...(feedsByItem.has(item.id) ? { rssFeed: feedsByItem.get(item.id)! } : {})
  }))
  if (collapse) for (const item of items) setCollapsedSeries(item, collapse)
  return { libraryItems: items, count: pagedInSql ? pagedInSql.count : ids.length }
}

/** Legacy's `display_title`: the name of the series a collapsed book stands for, else the item's own title. */
function displayTitleSql(collapse: CollapsePlan, settings: FilterSettings): SQL {
  const idList = collapse.bookSeriesToInclude.length ? sql.join(collapse.bookSeriesToInclude.map((v) => sql`${v.id}`), sql`, `) : sql``
  const name = settings.sortingIgnorePrefix ? sql.raw('s.nameIgnorePrefix') : sql.raw('s.name')
  const own = settings.sortingIgnorePrefix ? libraryItems.titleIgnorePrefix : libraryItems.title
  return sql`IFNULL((SELECT ${name} FROM bookSeries AS bs, series AS s WHERE bs.seriesId = s.id AND bs.bookId = ${books.id} AND bs.id IN (${idList})), ${own})`
}

/** Legacy: the first of the book's series (by link time) whose link is one a collapsed card stands for. */
function setCollapsedSeries(item: FilteredLibraryItem, collapse: CollapsePlan): void {
  const book = item.media
  if (!('series' in book) || !book.series.length) return
  const collapsed = book.series.find((s) => collapse.bookSeriesToInclude.some((c) => c.id === s.bookSeries.id))
  if (!collapsed) return
  const plan = collapse.bookSeriesToInclude.find((c) => c.id === collapsed.bookSeries.id)
  item.collapsedSeries = {
    id: collapsed.id,
    name: collapsed.name,
    nameIgnorePrefix: collapsed.nameIgnorePrefix,
    sequence: collapsed.bookSeries.sequence,
    numBooks: plan?.numBooks || 0,
    libraryItemIds: plan?.libraryItemIds || []
  }
}

/** Legacy `getLibraryItemsForSeries` (`libraryItemsBookFilters.js:1082`): the series' books the user may see, in sequence order. */
export async function getLibraryItemsForSeries(db: Db, series: SeriesRow, user: UserRow): Promise<FilteredLibraryItem[]> {
  return (await getFilteredLibraryItems(db, series.libraryId!, user, 'series', series.id, null, false, false, [], null, null)).libraryItems
}

/** Legacy `LibraryItem.getForAuthor` (`libraryFilters.getLibraryItemsForAuthor`): the author's books the user may see, newest first. */
export async function getForAuthor(db: Db, author: AuthorRow, user: UserRow): Promise<LibraryItemExpanded[]> {
  return (await getFilteredLibraryItems(db, author.libraryId!, user, 'authors', author.id, 'addedAt', true, false, [], null, null)).libraryItems
}

/** Legacy `getGenresWithCount` (same SQL, so ties fall as legacy's plan does). */
export async function getBookGenresWithCount(db: Db, libraryId: string): Promise<Array<{ genre: string; count: number }>> {
  const rows = await db.all<{ value: string; numItems: number }>(sql`SELECT value, count(*) AS numItems FROM books b, libraryItems li, json_each(b.genres) WHERE json_valid(b.genres) AND b.id = li.mediaId AND li.libraryId = ${libraryId} GROUP BY value ORDER BY numItems DESC;`)
  return rows.map((row) => ({ genre: row.value, count: row.numItems }))
}

/** Legacy `getBookLibraryStats`. */
export async function getBookLibraryStats(db: Db, libraryId: string): Promise<{ totalSize: number; totalDuration: number; numAudioFiles: number; totalItems: number }> {
  const [row] = await db.all<{ totalSize: number | null; totalDuration: number | null; numAudioFiles: number | null; totalItems: number | null }>(
    sql`SELECT SUM(li.size) AS totalSize, SUM(b.duration) AS totalDuration, SUM(json_array_length(b.audioFiles)) AS numAudioFiles, COUNT(*) AS totalItems FROM libraryItems li, books b WHERE b.id = li.mediaId AND li.libraryId = ${libraryId};`
  )
  return { totalSize: row?.totalSize || 0, totalDuration: row?.totalDuration || 0, numAudioFiles: row?.numAudioFiles || 0, totalItems: row?.totalItems || 0 }
}

/** Legacy `getLongestBooks`, limited to books `user` may see (fixed legacy leak, P2-R21). */
export async function getLongestBooks(db: Db, libraryId: string, limit: number, user: UserRow): Promise<Array<{ id: string; title: string | null; duration: number | null }>> {
  return db
    .select({ id: libraryItems.id, title: books.title, duration: books.duration })
    .from(books)
    .innerJoin(libraryItems, and(eq(libraryItems.mediaId, books.id), eq(libraryItems.libraryId, libraryId), eq(libraryItems.mediaType, 'book')))
    .where(userPermissionBookWhere(user))
    .orderBy(sql`${books.duration} DESC`)
    .limit(limit)
}

/**
 * Legacy `libraryItemsBookFilters.search`: books (title, subtitle, asin, isbn), narrators, tags, genres, series and authors matching `query`.
 * Rows come in table order where legacy's queries have no ORDER BY.
 */
export async function searchBooks(db: Db, library: { id: string }, user: UserRow, query: string, limit: number, offset: number, text: TextSearch) {
  const ids = await db
    .select({ id: libraryItems.id })
    .from(books)
    .innerJoin(libraryItems, and(eq(books.id, libraryItems.mediaId), eq(libraryItems.libraryId, library.id), eq(libraryItems.mediaType, 'book')))
    .where(and(or(text.match(books.title), text.match(books.subtitle), contains(books.asin, query), contains(books.isbn, query)), userPermissionBookWhere(user)))
    .orderBy(sql`${books}.rowid`)
    .limit(limit)
    .offset(offset)
  const items = await assembleItems(db, [...new Set(ids.map((r) => r.id))], () => ({}))
  const matchValue = text.match(sql`json_each.value`)
  // Fixed legacy leak (P2-R21): facets only count books the user may see.
  const bookPermission = userPermissionBookWhere(user)
  const permitted = bookPermission ? sql` AND b.id IN (SELECT id FROM books WHERE ${bookPermission})` : sql``
  const narrators = await db.all<{ value: string; numBooks: number }>(sql`SELECT value, count(*) AS numBooks FROM books b, libraryItems li, json_each(b.narrators) WHERE json_valid(b.narrators) AND ${matchValue} AND b.id = li.mediaId AND li.libraryId = ${library.id}${permitted} GROUP BY value LIMIT ${limit} OFFSET ${offset};`)
  const tags = await db.all<{ value: string; numItems: number }>(sql`SELECT value, count(*) AS numItems FROM books b, libraryItems li, json_each(b.tags) WHERE json_valid(b.tags) AND ${matchValue} AND b.id = li.mediaId AND li.libraryId = ${library.id}${permitted} GROUP BY value ORDER BY numItems DESC LIMIT ${limit} OFFSET ${offset};`)
  const genres = await db.all<{ value: string; numItems: number }>(sql`SELECT value, count(*) AS numItems FROM books b, libraryItems li, json_each(b.genres) WHERE json_valid(b.genres) AND ${matchValue} AND b.id = li.mediaId AND li.libraryId = ${library.id}${permitted} GROUP BY value ORDER BY numItems DESC LIMIT ${limit} OFFSET ${offset};`)

  const matchedSeries = await db
    .select()
    .from(series)
    .where(and(text.match(series.name), eq(series.libraryId, library.id)))
    .orderBy(sql`${series}.rowid`)
    .limit(limit)
    .offset(offset)
  const seriesMatches: Array<{ series: ReturnType<typeof seriesToOldJSON>; books: Array<ReturnType<typeof libraryItemToOldJSON>> }> = []
  if (matchedSeries.length) {
    const links = await db
      .select({ seriesId: bookSeries.seriesId, item: libraryItems, book: books })
      .from(bookSeries)
      .innerJoin(books, and(eq(books.id, bookSeries.bookId), userPermissionBookWhere(user)))
      .innerJoin(libraryItems, and(eq(libraryItems.mediaId, books.id), eq(libraryItems.mediaType, 'book')))
      .where(inArray(bookSeries.seriesId, matchedSeries.map((s) => s.id)))
      .orderBy(sql`${bookSeries}.rowid`)
    for (const s of matchedSeries) {
      // Legacy hangs the bare book on the item: no authors, no series.
      const seriesBooks = links.filter((l) => l.seriesId === s.id).map((l) => libraryItemToOldJSON({ ...l.item, media: { ...l.book, authors: [], series: [] } }))
      if (seriesBooks.length) seriesMatches.push({ series: seriesToOldJSON(s), books: seriesBooks })
    }
  }
  const authorMatches = await searchAuthors(db, library.id, text, limit, offset, bookPermission)
  return {
    book: items.map((libraryItem) => ({ libraryItem: libraryItemToOldJSONExpanded(libraryItem) })),
    narrators: narrators.map((row) => ({ name: row.value, numBooks: row.numBooks })),
    tags: tags.map((row) => ({ name: row.value, numItems: row.numItems })),
    genres: genres.map((row) => ({ name: row.value, numItems: row.numItems })),
    series: seriesMatches,
    authors: authorMatches
  }
}

/** The library fields the shelf queries read. */
export interface ShelfLibrary {
  id: string
  settings?: { onlyShowLaterBooksInContinueSeries?: boolean } | null
}

/**
 * Legacy `getContinueSeriesLibraryItems`: series with a finished book, none in progress and an unfinished book left (later than the
 * highest finished sequence when the library says so), most recently read first; each stands for its first unfinished book the user may see.
 * `series` on each item is the series card (legacy `libraryItem.series`); `media.series` is empty.
 */
export async function getContinueSeriesLibraryItems(db: Db, library: ShelfLibrary, user: UserRow, include: string[], limit: number, offset: number): Promise<{ libraryItems: FilteredLibraryItem[]; count: number }> {
  const laterOnly = !!library.settings?.onlyShowLaterBooksInContinueSeries
  const maxSequence = sql`(SELECT CAST(max(bs.sequence) as FLOAT) FROM bookSeries bs, mediaProgresses mp WHERE mp.mediaItemId = bs.bookId AND mp.isFinished = 1 AND mp.userId = ${user.id} AND bs.seriesId = series.id)`
  const notFinished = sql`SELECT count(*) FROM bookSeries bs LEFT OUTER JOIN mediaProgresses mp ON mp.mediaItemId = bs.bookId AND mp.userId = ${user.id} WHERE bs.seriesId = series.id AND (mp.isFinished = 0 OR mp.isFinished IS NULL)${laterOnly ? sql` AND CAST(bs.sequence as FLOAT) > ${maxSequence}` : sql``}`
  const hidden = user.extraData?.seriesHideFromContinueListening ?? []
  const where = and(
    eq(series.libraryId, library.id),
    hidden.length ? notInArray(series.id, hidden) : undefined,
    sql`(SELECT count(*) FROM mediaProgresses mp, bookSeries bs WHERE bs.seriesId = series.id AND mp.mediaItemId = bs.bookId AND mp.userId = ${user.id} AND mp.isFinished = 1) >= 1`,
    sql`(${notFinished}) >= 1`,
    sql`(SELECT count(*) FROM mediaProgresses mp, bookSeries bs WHERE mp.mediaItemId = bs.bookId AND mp.userId = ${user.id} AND bs.seriesId = series.id AND mp.isFinished = 0 AND mp.currentTime > 0) = 0`
  )
  const rows = await db
    .select({ series, maxSequence: laterOnly ? maxSequence.mapWith(Number).as('maxSequence') : sql<number | null>`NULL`.as('maxSequence') })
    .from(series)
    .where(where)
    .orderBy(sql`(SELECT max(mp.updatedAt) FROM bookSeries bs, mediaProgresses mp WHERE mp.mediaItemId = bs.bookId AND mp.userId = ${user.id} AND bs.seriesId = series.id) DESC`, sql`${series}.rowid`)
    .limit(limit)
    .offset(offset)
  const [counted] = await db.select({ n: countDistinct(series.id) }).from(series).where(where)

  const permission = userPermissionBookWhere(user)
  const picks: Array<{ itemId: string; series: ItemSeriesSequence }> = []
  for (const row of rows) {
    // The series' books this user has not finished and may see, by sequence (no sequence last).
    const links = await db
      .select({ sequence: bookSeries.sequence, itemId: libraryItems.id })
      .from(bookSeries)
      .innerJoin(books, and(eq(books.id, bookSeries.bookId), permission))
      .innerJoin(libraryItems, and(eq(libraryItems.mediaId, books.id), eq(libraryItems.mediaType, 'book')))
      .where(and(eq(bookSeries.seriesId, row.series.id), sql`NOT EXISTS (SELECT 1 FROM mediaProgresses mp WHERE mp.mediaItemId = ${books.id} AND mp.userId = ${user.id} AND mp.isFinished = 1)`))
      .orderBy(sql`CAST(${bookSeries.sequence} AS FLOAT) ASC NULLS LAST`, sql`${bookSeries}.rowid`)
    if (!links.length) continue
    let index = 0
    if (laterOnly) {
      index = links.findIndex((l) => parseFloat(l.sequence as string) > (row.maxSequence as number))
      if (index === -1) continue
    }
    picks.push({ itemId: links[index]!.itemId, series: { id: row.series.id, name: row.series.name, sequence: links[index]!.sequence } })
  }
  const feedsByItem = include.includes('rssfeed') ? await loadFirstFeeds(db, picks.map((p) => p.itemId)) : new Map()
  const loaded = new Map((await assembleItems(db, picks.map((p) => p.itemId), (item) => (feedsByItem.has(item.id) ? { rssFeed: feedsByItem.get(item.id)! } : {}))).map((i) => [i.id, i]))
  const items = picks.flatMap((p) => {
    const item = loaded.get(p.itemId)
    return item ? [{ ...item, series: p.series, media: { ...item.media, series: [] } as typeof item.media }] : []
  })
  return { libraryItems: items, count: counted?.n ?? 0 }
}

/**
 * Legacy `getDiscoverLibraryItems`: random books the user has not started, with only the first book of a series that has no progress.
 * `count` is every candidate, the items a random `limit` of them (ORDER BY RANDOM()).
 */
export async function getDiscoverLibraryItems(db: Db, libraryId: string, user: UserRow, include: string[], limit: number): Promise<{ libraryItems: FilteredLibraryItem[]; count: number }> {
  const permission = userPermissionBookWhere(user)
  // Step 1: a random `limit` of the series nothing of which was started, each with its first book the user may see.
  const notStarted = await db
    .select({ id: series.id })
    .from(series)
    .where(and(eq(series.libraryId, libraryId), sql`(SELECT count(*) FROM bookSeries bs LEFT OUTER JOIN mediaProgresses mp ON mp.mediaItemId = bs.bookId WHERE bs.seriesId = series.id AND mp.userId = ${user.id} AND (mp.isFinished = 1 OR mp.currentTime > 0)) = 0`))
    .orderBy(sql`RANDOM()`)
    .limit(limit)
  const firstBooks: string[] = []
  for (const s of notStarted) {
    const [first] = await db
      .select({ bookId: bookSeries.bookId })
      .from(bookSeries)
      .innerJoin(books, and(eq(books.id, bookSeries.bookId), permission))
      .where(eq(bookSeries.seriesId, s.id))
      .orderBy(sql`CAST(${bookSeries.sequence} AS FLOAT) ASC NULLS LAST`, sql`${bookSeries}.rowid`)
      .limit(1)
    if (first?.bookId) firstBooks.push(first.bookId)
  }

  // Step 2: books without progress that are in no series or are one of those first books.
  const candidate = and(
    or(isNull(mediaProgresses.isFinished), eq(mediaProgresses.isFinished, false)),
    or(isNull(mediaProgresses.currentTime), eq(mediaProgresses.currentTime, 0)),
    or(sql`(SELECT COUNT(*) FROM bookSeries bs where bs.bookId = ${books.id}) = 0`, firstBooks.length ? inArray(books.id, firstBooks) : sql`0`),
    permission
  )
  const base = () =>
    db
      .select({ id: books.id, itemId: libraryItems.id })
      .from(books)
      .innerJoin(libraryItems, and(eq(libraryItems.mediaId, books.id), eq(libraryItems.libraryId, libraryId), eq(libraryItems.mediaType, 'book')))
      .leftJoin(mediaProgresses, and(eq(mediaProgresses.mediaItemId, books.id), eq(mediaProgresses.userId, user.id)))
      .where(candidate)
  const [counted] = await db
    .select({ n: countDistinct(books.id) })
    .from(books)
    .innerJoin(libraryItems, and(eq(libraryItems.mediaId, books.id), eq(libraryItems.libraryId, libraryId), eq(libraryItems.mediaType, 'book')))
    .leftJoin(mediaProgresses, and(eq(mediaProgresses.mediaItemId, books.id), eq(mediaProgresses.userId, user.id)))
    .where(candidate)
  const selected = await base().orderBy(sql`RANDOM()`).limit(limit)
  const ids = [...new Set(selected.map((r) => r.itemId))]
  if (!ids.length) return { libraryItems: [], count: counted?.n ?? 0 }
  const feedsByItem = include.includes('rssfeed') ? await loadFirstFeeds(db, ids) : new Map()
  const items = await assembleItems(db, ids, (item) => (feedsByItem.has(item.id) ? { rssFeed: feedsByItem.get(item.id)! } : {}))
  return { libraryItems: items, count: counted?.n ?? 0 }
}
