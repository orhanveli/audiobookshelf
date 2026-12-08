// Legacy `utils/queries/libraryItemsBookFilters.js`. S6 ports the `series` and `authors` filter groups with no sort or
// `addedAt`; A1.1 adds the other groups, sorts, `collapseseries` and `include`, keeping these signatures.
import { and, asc, desc, eq, sql, type SQL } from 'drizzle-orm'
import type { Db } from '../../db'
import { authors, bookAuthors, books, bookSeries, libraryItems, series, type AuthorRow, type SeriesRow, type UserRow } from '../../db/schema'
import { loadMedia, type LibraryItemExpanded } from '../library-items'
import { userPermissionBookWhere } from '../permission-filters'

/**
 * Legacy `getFilteredLibraryItems` (`libraryItemsBookFilters.js:402`): the library's books in `filterGroup` that `user` may see,
 * each loaded as `getExpandedById` would, with `count` the total before `limit`/`offset` (`limit` 0 or null: no limit).
 *
 * Legacy's ORDER BY leaves ties to SQLite's plan; they are pinned here to the plan legacy gets on the fixture after its startup
 * ANALYZE: the series group scans `bookSeries` into a sorter (ties in `bookSeries` row order), the authors group walks the
 * `libraryItems (libraryId, mediaType, createdAt)` index (ties in `libraryItems` row order, in the sort's direction).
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
  isHomePage = false
): Promise<{ libraryItems: LibraryItemExpanded[]; count: number }> {
  if (filterGroup === 'series' && collapseseries) collapseseries = false
  // shortcut: only what S6's callers use is ported; A1.1 replaces this guard with the rest of legacy's groups, sorts and includes.
  if ((filterGroup !== 'series' && filterGroup !== 'authors') || (sortBy !== null && sortBy !== 'addedAt') || collapseseries || include.length || isHomePage) {
    throw new Error(`getFilteredLibraryItems: not ported yet (${JSON.stringify({ filterGroup, sortBy, collapseseries, include, isHomePage })})`)
  }

  const order: SQL[] = sortBy === 'addedAt' ? [(sortDesc ? desc : asc)(libraryItems.createdAt)] : []
  const query = db
    .select({ item: libraryItems })
    .from(books)
    .innerJoin(libraryItems, and(eq(books.id, libraryItems.mediaId), eq(libraryItems.libraryId, libraryId), eq(libraryItems.mediaType, 'book')))
    .$dynamic()
  if (filterGroup === 'series') {
    query.innerJoin(bookSeries, eq(books.id, bookSeries.bookId)).innerJoin(series, and(eq(series.id, bookSeries.seriesId), eq(series.id, filterValue!)))
    // Legacy's secondary sort by sequence (any sort but `sequence`).
    order.push(sql`CAST(${bookSeries.sequence} AS FLOAT) ASC NULLS LAST`, sql`${bookSeries}.rowid ASC`)
  } else {
    query.innerJoin(bookAuthors, eq(books.id, bookAuthors.bookId)).innerJoin(authors, and(eq(authors.id, bookAuthors.authorId), eq(authors.id, filterValue!)))
    order.push(sql`${libraryItems}.rowid ${sortBy === 'addedAt' && sortDesc ? sql`desc` : sql`asc`}`)
  }
  const rows = await query.where(userPermissionBookWhere(user)).orderBy(...order)

  const start = offset ?? 0
  const page = rows.slice(start, limit ? start + limit : undefined).map((r) => r.item)
  const media = await loadMedia(db, page)
  return { libraryItems: page.flatMap((item) => (media.has(item.id) ? [{ ...item, media: media.get(item.id)!.media }] : [])), count: rows.length }
}

/** Legacy `getLibraryItemsForSeries` (`libraryItemsBookFilters.js:1082`): the series' books the user may see, in sequence order. */
export async function getLibraryItemsForSeries(db: Db, series: SeriesRow, user: UserRow): Promise<LibraryItemExpanded[]> {
  return (await getFilteredLibraryItems(db, series.libraryId!, user, 'series', series.id, null, false, false, [], null, null)).libraryItems
}

/** Legacy `LibraryItem.getForAuthor` (`libraryFilters.getLibraryItemsForAuthor`): the author's books the user may see, newest first. */
export async function getForAuthor(db: Db, author: AuthorRow, user: UserRow): Promise<LibraryItemExpanded[]> {
  return (await getFilteredLibraryItems(db, author.libraryId!, user, 'authors', author.id, 'addedAt', true, false, [], null, null)).libraryItems
}
