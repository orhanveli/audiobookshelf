// Legacy `utils/queries/libraryItemsBookFilters.js`. S6 ports the `series` (by id) and `authors` filter groups with no sort
// or `addedAt`; A1.1 adds the other groups, sorts, `collapseseries` and `include`, keeping these signatures.
import { and, asc, desc, eq, sql, type SQL } from 'drizzle-orm'
import type { Db } from '../../db'
import { authors, bookAuthors, books, bookSeries, libraryItems, series, type AuthorRow, type LibraryItemRow, type SeriesRow, type UserRow } from '../../db/schema'
import { loadMedia, type LibraryItemExpanded } from '../library-items'
import { userPermissionBookWhere } from '../permission-filters'

/** Legacy's `libraryItem.series` for the series filter: the filtered series and this book's sequence in it. */
export interface ItemSeriesSequence {
  id: string
  name: string | null
  sequence: string | null
}
/** An item of `getFilteredLibraryItems`; `series` is set by the `series` group only. */
export type FilteredLibraryItem = LibraryItemExpanded & { series?: ItemSeriesSequence }

/**
 * Legacy `getFilteredLibraryItems` (`libraryItemsBookFilters.js:402`): the library's books in `filterGroup` that `user` may see,
 * each loaded as `getExpandedById` would, with `count` the total before `limit`/`offset` (`limit` 0 or null: no limit).
 * A book linked twice to the series or author is one item, counted once (legacy's `distinct`, rows folded by book).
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
): Promise<{ libraryItems: FilteredLibraryItem[]; count: number }> {
  if (filterGroup === 'series' && collapseseries) collapseseries = false
  // shortcut: only what S6's callers use is ported; A1.1 replaces this guard with the rest of legacy's groups (including
  // `series.no-series`, a left join on series), sorts, `collapseseries` and includes.
  if (
    (filterGroup !== 'series' && filterGroup !== 'authors') ||
    (filterGroup === 'series' && filterValue === 'no-series') ||
    (sortBy !== null && sortBy !== 'addedAt') ||
    collapseseries ||
    include.length ||
    isHomePage
  ) {
    throw new Error(`getFilteredLibraryItems: not ported yet (${JSON.stringify({ filterGroup, filterValue, sortBy, collapseseries, include, isHomePage })})`)
  }

  const itemJoin = and(eq(books.id, libraryItems.mediaId), eq(libraryItems.libraryId, libraryId), eq(libraryItems.mediaType, 'book'))
  const where = userPermissionBookWhere(user)
  const order: SQL[] = sortBy === 'addedAt' ? [(sortDesc ? desc : asc)(libraryItems.createdAt)] : []
  let rows: Array<{ item: LibraryItemRow; series?: ItemSeriesSequence }>
  if (filterGroup === 'series') {
    // Legacy's secondary sort by sequence (any sort but `sequence`).
    order.push(sql`CAST(${bookSeries.sequence} AS FLOAT) ASC NULLS LAST`, sql`${bookSeries}.rowid ASC`)
    rows = await db
      .select({ item: libraryItems, series: { id: series.id, name: series.name, sequence: bookSeries.sequence } })
      .from(books)
      .innerJoin(libraryItems, itemJoin)
      .innerJoin(bookSeries, eq(books.id, bookSeries.bookId))
      .innerJoin(series, and(eq(series.id, bookSeries.seriesId), eq(series.id, filterValue!)))
      .where(where)
      .orderBy(...order)
    // Legacy: `sequence: book.series[0].bookSeries?.sequence || null`.
    for (const row of rows) row.series!.sequence ||= null
  } else {
    order.push(sql`${libraryItems}.rowid ${sortBy === 'addedAt' && sortDesc ? sql`desc` : sql`asc`}`)
    rows = await db
      .select({ item: libraryItems })
      .from(books)
      .innerJoin(libraryItems, itemJoin)
      .innerJoin(bookAuthors, eq(books.id, bookAuthors.bookId))
      .innerJoin(authors, and(eq(authors.id, bookAuthors.authorId), eq(authors.id, filterValue!)))
      .where(where)
      .orderBy(...order)
  }

  // First row per item, in order.
  const byItem = new Map<string, (typeof rows)[number]>()
  for (const row of rows) if (!byItem.has(row.item.id)) byItem.set(row.item.id, row)
  const distinct = [...byItem.values()]
  const start = offset ?? 0
  const page = distinct.slice(start, limit ? start + limit : undefined)
  const media = await loadMedia(db, page.map((r) => r.item))
  return {
    libraryItems: page.flatMap(({ item, series: s }) => {
      const loaded = media.get(item.id)
      if (!loaded) return []
      return [s ? { ...item, media: loaded.media, series: s } : { ...item, media: loaded.media }]
    }),
    count: distinct.length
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
