// Legacy `utils/queries/seriesFilters.js` (`getFilteredSeries`) and `libraryFilters.getSeriesMostRecentlyAdded`.
import { and, eq, gte, inArray, sql, type SQL } from 'drizzle-orm'
import { canAccessExplicitContent } from '../../auth/item-access'
import type { Db } from '../../db'
import { bookSeries, books, feeds, libraryItems, series, type SeriesRow, type UserRow } from '../../db/schema'
import { sequenceOrNull } from '../../lib/sorting'
import { feedToOldJSONMinified } from '../../serializers/feed'
import { libraryItemToOldJSONMinified } from '../../serializers/library-item'
import { seriesToOldJSON } from '../../serializers/series'
import { userPermissionBookWhere } from '../permission-filters'
import { feedAccess } from '../feed-access'
import { decode } from './library-filters'
import { assembleItems } from './library-item-filters'
import type { FilterSettings } from './library-items-book-filters'

const DAY_MS = 24 * 60 * 60 * 1000
const rowid = sql`series.rowid`
const SEARCH_GROUPS = ['genres', 'tags', 'authors', 'progress', 'narrators', 'publishers', 'languages']

/** The library fields these queries read. */
export interface SeriesLibrary {
  id: string
  settings?: { hideSingleBookSeries?: boolean } | null
}

/** Legacy's `(SELECT count(*) FROM books b, bookSeries bs WHERE ...)` count of a series' books. */
const booksOfSeries = (extra?: SQL) => sql`SELECT count(*) FROM books b, bookSeries bs WHERE bs.seriesId = series.id AND bs.bookId = b.id${extra ? sql` AND ${extra}` : sql``}`

/** The explicit-content and tag rules legacy appends to a series count query over `books b` (`attrQuery` in `seriesFilters`). */
function permissionOnB(user: UserRow): SQL {
  const perms = user.permissions
  let out = sql``
  if (!canAccessExplicitContent(user)) out = sql`${out} AND b.explicit = 0`
  if (!perms?.accessAllTags && !perms?.selectedTagsNotAccessible && !perms?.itemTagsSelected?.length) {
    out = sql`${out} AND 0`
  } else if (!perms?.accessAllTags && perms?.itemTagsSelected?.length) {
    const tags = sql.join(perms.itemTagsSelected.map((t) => sql`${t}`), sql`, `)
    out = sql`${out} AND (SELECT count(*) FROM json_each(tags) WHERE json_valid(tags) AND json_each.value IN (${tags})) ${perms.selectedTagsNotAccessible ? sql`= 0` : sql`> 0`}`
  }
  return out
}

/** `limit` and `offset` as Sequelize writes them: `limit` 0 is `LIMIT 0`, not no limit. */
function paged<T extends { limit(n: number): T; offset(n: number): T }>(query: T, limit: number | null, offset: number | null): T {
  return limit === null ? query : query.limit(limit).offset(offset ?? 0)
}

/** The first feed of each series that the user may learn of (`feedAccess`). */
async function firstFeeds(db: Db, seriesIds: string[], user: UserRow) {
  const result = new Map<string, ReturnType<typeof feedToOldJSONMinified>>()
  if (!seriesIds.length) return result
  const rows = await db
    .select()
    .from(feeds)
    .where(and(inArray(feeds.entityId, seriesIds), eq(feeds.entityType, 'series')))
    .orderBy(sql`${feeds}.rowid`)
  const mayLearn = await feedAccess(db, rows)
  for (const feed of rows) if (!result.has(feed.entityId!) && mayLearn(feed, user)) result.set(feed.entityId!, feedToOldJSONMinified(feed))
  return result
}

/** Legacy's in-JS sort of a series' books: no sequence last, numeric-aware compare otherwise (its comparator is inconsistent for two empties; ported as is). */
const bySequence = (a: { sequence: string | null }, b: { sequence: string | null }): number => {
  if (!sequenceOrNull(a.sequence)) return 1
  if (!sequenceOrNull(b.sequence)) return -1
  return a.sequence!.localeCompare(b.sequence!, undefined, { numeric: true, sensitivity: 'base' })
}

/**
 * The books of each series the user may see, as minified items sorted by sequence (legacy's separate `bookSeries` include with the book's
 * item). `bare`: authors and series emptied, as `getSeriesMostRecentlyAdded` does.
 */
async function loadSeriesBooks(db: Db, seriesIds: string[], user: UserRow, bare: boolean): Promise<Map<string, unknown[]>> {
  const result = new Map<string, unknown[]>()
  if (!seriesIds.length) return result
  const links = await db
    .select({ seriesId: bookSeries.seriesId, sequence: bookSeries.sequence, itemId: libraryItems.id })
    .from(bookSeries)
    .innerJoin(books, and(eq(books.id, bookSeries.bookId), userPermissionBookWhere(user)))
    .innerJoin(libraryItems, and(eq(libraryItems.mediaId, books.id), eq(libraryItems.mediaType, 'book')))
    .where(inArray(bookSeries.seriesId, seriesIds))
    .orderBy(sql`${bookSeries}.rowid`)
  const items = new Map((await assembleItems(db, [...new Set(links.map((l) => l.itemId))], () => ({}))).map((i) => [i.id, i]))
  for (const id of seriesIds) {
    const own = links.filter((l) => l.seriesId === id && items.has(l.itemId)).sort(bySequence)
    result.set(
      id,
      own.map((l) => {
        const item = items.get(l.itemId)!
        return libraryItemToOldJSONMinified(bare ? { ...item, media: { ...item.media, authors: [], series: [] } as typeof item.media } : item)
      })
    )
  }
  return result
}

/** Legacy `getFilteredSeries`: `limit` 0 is a real `LIMIT 0` (legacy never maps it to none). */
export async function getFilteredSeries(
  db: Db,
  library: SeriesLibrary,
  user: UserRow,
  filterBy: string | undefined,
  sortBy: string | undefined,
  sortDesc: boolean,
  include: string[],
  limit: number,
  offset: number,
  settings: FilterSettings
): Promise<{ series: unknown[]; count: number }> {
  let filterValue: string | null = null
  let filterGroup: string | null = null
  if (filterBy) {
    const group = SEARCH_GROUPS.find((g) => filterBy.startsWith(g + '.'))
    filterGroup = group || filterBy
    filterValue = group ? decode(filterBy.replace(`${group}.`, '')) : null
  }

  const where: SQL[] = [eq(series.libraryId, library.id)]
  if (library.settings?.hideSingleBookSeries) where.push(sql`(${booksOfSeries()}) > 1`)

  const progressJoin = sql`SELECT count(*) FROM books b, bookSeries bs LEFT OUTER JOIN mediaProgresses mp ON mp.mediaItemId = b.id AND mp.userId = ${user.id} WHERE bs.seriesId = series.id AND bs.bookId = b.id`
  let attr: SQL | null = null
  if (filterGroup && ['genres', 'tags', 'narrators'].includes(filterGroup)) {
    const column = sql.raw(`b.${filterGroup}`)
    attr = sql`SELECT count(*) FROM books b, bookSeries bs WHERE bs.seriesId = series.id AND bs.bookId = b.id AND (SELECT count(*) FROM json_each(${column}) WHERE json_valid(${column}) AND json_each.value = ${filterValue}) > 0`
  } else if (filterGroup === 'authors') {
    attr = sql`SELECT count(*) FROM books b, bookSeries bs, bookAuthors ba WHERE bs.seriesId = series.id AND bs.bookId = b.id AND ba.bookId = b.id AND ba.authorId = ${filterValue}`
  } else if (filterGroup === 'publishers') {
    attr = sql`SELECT count(*) FROM books b, bookSeries bs WHERE bs.seriesId = series.id AND bs.bookId = b.id AND b.publisher = ${filterValue}`
  } else if (filterGroup === 'languages') {
    attr = sql`SELECT count(*) FROM books b, bookSeries bs WHERE bs.seriesId = series.id AND bs.bookId = b.id AND b.language = ${filterValue}`
  } else if (filterGroup === 'progress') {
    if (filterValue === 'not-finished') {
      attr = sql`${progressJoin} AND (mp.isFinished IS NULL OR mp.isFinished = 0)`
    } else if (filterValue === 'finished') {
      where.push(sql`(${progressJoin} AND (mp.isFinished IS NULL OR mp.isFinished = 0)) = 0`)
    } else if (filterValue === 'not-started') {
      where.push(sql`(${progressJoin} AND (mp.isFinished = 1 OR mp.currentTime > 0 OR mp.ebookProgress > 0)) = 0`)
    } else if (filterValue === 'in-progress') {
      attr = sql`${progressJoin} AND (mp.currentTime > 0 OR mp.ebookProgress > 0) AND mp.isFinished = 0`
    }
  }
  // Only series with at least one book the user may see.
  if (userPermissionBookWhere(user)) {
    attr = sql`${attr ?? booksOfSeries()}${permissionOnB(user)}`
  }
  if (attr) where.push(sql`(${attr}) > 0`)

  const dir = sql.raw(sortDesc ? 'DESC' : 'ASC')
  const order: SQL[] = []
  let totalDuration: SQL | null = null
  if (sortBy === 'numBooks') order.push(sql`(SELECT count(*) FROM bookSeries bs WHERE bs.seriesId = series.id) ${dir}`)
  else if (sortBy === 'addedAt') order.push(sql`series.createdAt ${dir}`)
  else if (sortBy === 'name') order.push(settings.sortingIgnorePrefix ? sql`series.nameIgnorePrefix COLLATE NOCASE ${dir}` : sql`series.name COLLATE NOCASE ${dir}`)
  else if (sortBy === 'totalDuration') {
    totalDuration = sql`(SELECT SUM(b.duration) FROM books b, bookSeries bs WHERE bs.seriesId = series.id AND b.id = bs.bookId)`
    order.push(sql`${totalDuration} ${dir}`)
  } else if (sortBy === 'lastBookAdded') order.push(sql`(SELECT MAX(b.createdAt) FROM books b, bookSeries bs WHERE bs.seriesId = series.id AND b.id = bs.bookId) ${dir}`)
  else if (sortBy === 'lastBookUpdated') order.push(sql`(SELECT MAX(b.updatedAt) FROM books b, bookSeries bs WHERE bs.seriesId = series.id AND b.id = bs.bookId) ${dir}`)
  else if (sortBy === 'random') order.push(sql`RANDOM()`)
  order.push(rowid)

  const base = db
    .select({ series, totalDuration: (totalDuration ?? sql`NULL`).mapWith(Number).as('totalDuration') })
    .from(series)
    .where(and(...where))
    .orderBy(...order)
    .$dynamic()
  const rows = await paged(base, limit, offset)
  const [counted] = await db.select({ n: sql<number>`count(distinct ${series.id})` }).from(series).where(and(...where))

  const ids = rows.map((r) => r.series.id)
  const feedBySeries = include.includes('rssfeed') ? await firstFeeds(db, ids, user) : new Map()
  const booksBySeries = await loadSeriesBooks(db, ids, user, false)
  return {
    series: rows.map(({ series: s, totalDuration: duration }) => {
      const json: Record<string, unknown> = seriesToOldJSON(s)
      if (totalDuration && duration) json.totalDuration = duration
      if (feedBySeries.has(s.id)) json.rssFeed = feedBySeries.get(s.id)
      json.books = booksBySeries.get(s.id)
      return json
    }),
    count: counted?.n ?? 0
  }
}

/** Legacy `getSeriesMostRecentlyAdded`: series created in the last 60 days with a book the user may see, newest first. */
export async function getSeriesMostRecentlyAdded(db: Db, library: SeriesLibrary, user: UserRow, include: string[], limit: number): Promise<{ series: unknown[]; count: number }> {
  const where: SQL[] = [eq(series.libraryId, library.id), gte(series.createdAt, new Date(Date.now() - 60 * DAY_MS))]
  if (library.settings?.hideSingleBookSeries) where.push(sql`(${booksOfSeries()}) > 1`)
  if (userPermissionBookWhere(user)) where.push(sql`(${booksOfSeries()}${permissionOnB(user)}) > 0`)
  const rows: SeriesRow[] = await db.select().from(series).where(and(...where)).orderBy(sql`series.createdAt DESC`, rowid).limit(limit)
  const [counted] = await db.select({ n: sql<number>`count(distinct ${series.id})` }).from(series).where(and(...where))
  const ids = rows.map((r) => r.id)
  const feedBySeries = include.includes('rssfeed') ? await firstFeeds(db, ids, user) : new Map()
  const booksBySeries = await loadSeriesBooks(db, ids, user, true)
  return {
    series: rows.map((s) => {
      const json: Record<string, unknown> = seriesToOldJSON(s)
      if (feedBySeries.has(s.id)) json.rssFeed = feedBySeries.get(s.id)
      json.books = booksBySeries.get(s.id)
      return json
    }),
    count: counted?.n ?? 0
  }
}
