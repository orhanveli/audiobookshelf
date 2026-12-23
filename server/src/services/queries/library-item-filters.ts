import { and, desc, eq, inArray, sql, type AnyColumn, type SQL } from 'drizzle-orm'
import type { Db } from '../../db'
import { bookSeries, feeds, libraryItems, type FeedRow, type LibraryItemRow } from '../../db/schema'
import { loadMedia, type LibraryItemExpanded } from '../library-items'

// The parts of legacy's filtered item queries (`libraryItemsBookFilters` / `libraryItemsPodcastFilters`) both media types share:
// the item assembly after the ordered ids are known.

/** Legacy's `libraryItem.series` for the series filter: the filtered series and this book's sequence in it. */
export interface ItemSeriesSequence {
  id: string
  name: string | null
  sequence: string | null
}

/** The series a collapsed card stands for (legacy `libraryItem.collapsedSeries`, key order as legacy builds it). */
export interface CollapsedSeries {
  id: string
  name: string | null
  nameIgnorePrefix: string | null
  sequence: string | null
  numBooks: number
  libraryItemIds: string[]
}

/** An item of the filtered queries: loaded as `getExpandedById` would, plus what legacy hangs on the Sequelize instance. */
export type FilteredLibraryItem = LibraryItemExpanded & {
  /** The series group only. */
  series?: ItemSeriesSequence
  collapsedSeries?: CollapsedSeries
  /** `feed-open` or `include=rssfeed`: the item's first feed (legacy `libraryItem.feeds[0]`). */
  rssFeed?: FeedRow
  /** Podcasts with `include=numepisodesincomplete`. */
  numEpisodesIncomplete?: number
}

/** A query with a long `IN (...)` list is split so a whole-library load never nears SQLite's bound-parameter limit. */
const CHUNK = 500
export const chunks = <T>(list: T[]): T[][] => Array.from({ length: Math.ceil(list.length / CHUNK) }, (_, i) => list.slice(i * CHUNK, (i + 1) * CHUNK))

/** The item rows for `ids`, by id. */
export async function loadItemRows(db: Db, ids: string[]): Promise<Map<string, LibraryItemRow>> {
  const rows = new Map<string, LibraryItemRow>()
  for (const part of chunks(ids)) for (const row of await db.select().from(libraryItems).where(inArray(libraryItems.id, part))) rows.set(row.id, row)
  return rows
}

/** Legacy's `libraryItem.feeds[0]` for each item (the include is a separate query without ORDER BY: table order). */
export async function loadFirstFeeds(db: Db, itemIds: string[]): Promise<Map<string, FeedRow>> {
  const result = new Map<string, FeedRow>()
  for (const part of chunks(itemIds)) {
    const rows = await db
      .select()
      .from(feeds)
      .where(and(inArray(feeds.entityId, part), eq(feeds.entityType, 'libraryItem')))
      .orderBy(sql`${feeds}.rowid`)
    for (const feed of rows) if (!result.has(feed.entityId!)) result.set(feed.entityId!, feed)
  }
  return result
}

/**
 * The page of already ordered, distinct item ids as items: each loaded like `getExpandedById` (an item whose book or podcast row is
 * missing is left out), with `extras` merged in per id.
 */
export async function assembleItems(db: Db, ids: string[], extras: (item: LibraryItemRow) => Partial<FilteredLibraryItem>): Promise<FilteredLibraryItem[]> {
  const rows = await loadItemRows(db, ids)
  const items = ids.flatMap((id) => (rows.has(id) ? [rows.get(id)!] : []))
  const media = await loadMedia(db, items)
  return items.flatMap((item) => {
    const loaded = media.get(item.id)
    return loaded ? [{ ...item, media: loaded.media, ...extras(item) }] : []
  })
}

/** Legacy's `CAST(bookSeries.sequence AS FLOAT)` for sorting, with a blank sequence (stored by legacy) as NULL instead of 0 (upstream #5008). */
export const sequenceNumber = sql`CAST(NULLIF(TRIM(${bookSeries.sequence}), '') AS FLOAT)`

/** `column LIKE %query%` with `%`, `_` and `\` in the query as plain text (legacy leaves them wildcards, upstream #5685); the pattern is bound. */
export const contains = (column: SQL | AnyColumn, query: string): SQL => sql`${column} LIKE ${`%${query.replace(/[\\%_]/g, '\\$&')}%`} ESCAPE '\\'`

/**
 * Legacy `Database.TextSearchQuery`: `LIKE %query%`, with `unaccent` on the column too when the nunicode extension is loaded
 * (`NUSQLITE3_PATH`) and the query itself has no accent (a query with an accent matches the column as it is).
 */
export class TextSearch {
  private constructor(
    private readonly query: string,
    private readonly supportsUnaccent: boolean,
    private readonly hasAccents: boolean
  ) {}

  static async create(db: Db, supportsUnaccent: boolean, query: string): Promise<TextSearch> {
    if (!supportsUnaccent) return new TextSearch(query, false, false)
    const [row] = await db.all<{ normalized_query: string }>(sql`SELECT unaccent(${query}) AS normalized_query`)
    return new TextSearch(query, true, query !== row!.normalized_query)
  }

  /** Legacy `matchExpression(column)`. */
  match(column: SQL | AnyColumn): SQL {
    return contains(this.supportsUnaccent && !this.hasAccents ? sql`unaccent(${column})` : column, this.query)
  }
}

/** Legacy `getLargestItems`: the biggest items of a library with their title; `permitted` (a condition on `libraryItems`) hides what the user may not see (fixed legacy leak, P2-R21). */
export async function getLargestItems(db: Db, libraryId: string, limit: number, permitted?: SQL): Promise<Array<{ id: string; title: string | null; size: number | null }>> {
  const rows = await db.select().from(libraryItems).where(and(eq(libraryItems.libraryId, libraryId), permitted)).orderBy(desc(libraryItems.size), sql`${libraryItems}.rowid`).limit(limit)
  const media = await loadMedia(db, rows)
  return rows.map((item) => ({ id: item.id, title: media.get(item.id)?.media.title ?? null, size: item.size }))
}

/** Legacy (Sequelize) pairs an offset without a limit with this huge LIMIT; SQLite has no bare OFFSET, and Drizzle drops a negative limit. */
export const NO_LIMIT = Number.MAX_SAFE_INTEGER
