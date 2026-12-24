// The authors and series of scanner/BookScanner.js: links made with a book, and what is left without books after a scan.
import { and, count, eq, isNull, or, sql, type AnyColumn } from 'drizzle-orm'
import { usersOfLibrary } from '../auth/library-access'
import type { Db } from '../db'
import { authors, bookAuthors, bookSeries, series, type AuthorRow } from '../db/schema'
import { LogLevel } from '../lib/logger'
import { nameToLastFirst } from '../lib/parse-full-name'
import { getTitleIgnorePrefix } from '../lib/sorting'
import type { PortContext } from '../ports/context'
import type { ScanLog } from './scan-log'

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/** An author or series a book gets. `isNew`: the row is not in the database yet, `id` is the one it will have. */
export interface NamedLink {
  id: string
  name: string
  isNew: boolean
}
export type AuthorLink = NamedLink & { createdAt: Date }
export type SeriesLink = NamedLink & { createdAt: Date; sequence: string | null }

/** What a transaction added, for `announceAdded` after its commit. */
export interface AddedRows {
  authors: AuthorRow[]
  series: Array<{ id: string; name: string }>
  /** Authors that existed and got one more book. */
  linkedAuthorIds: string[]
}

/** With the name the database has: without filter data the lookup ignores case. */
const toLink = (id: string | null, stored: { name: string | null } | undefined, name: string): NamedLink => ({ id: id ?? crypto.randomUUID(), name: stored?.name ?? name, isNew: !id })
const hasId = (links: NamedLink[], id: string | null) => links.some((link) => link.id === id)

/** Finds each author by name, once; one that does not exist gets an id. */
export async function resolveAuthors({ db, filterData }: PortContext, libraryId: string, names: string[]): Promise<NamedLink[]> {
  const links: NamedLink[] = []
  for (const name of names) {
    const id = await filterData.getAuthorIdByName(libraryId, name)
    if (hasId(links, id)) continue
    const [stored] = id ? await db.select({ name: authors.name }).from(authors).where(eq(authors.id, id)) : []
    links.push(toLink(id, stored, name))
  }
  return links
}

export async function resolveSeries({ db, filterData }: PortContext, libraryId: string, list: Array<{ name: string; sequence: string | null }>): Promise<Array<NamedLink & { sequence: string | null }>> {
  const links: Array<NamedLink & { sequence: string | null }> = []
  for (const { name, sequence } of list) {
    const id = await filterData.getSeriesIdByName(libraryId, name)
    if (hasId(links, id)) continue
    const [stored] = id ? await db.select({ name: series.name }).from(series).where(eq(series.id, id)) : []
    links.push({ ...toLink(id, stored, name), sequence })
  }
  return links
}

/** Links the book, creating the new authors and series. A link that exists already is left as it is. */
export function insertLinks(tx: Tx, { settings }: PortContext, libraryId: string, bookId: string, authorLinks: AuthorLink[], seriesLinks: SeriesLink[]): AddedRows {
  const added: AddedRows = { authors: [], series: [], linkedAuthorIds: [] }
  const now = new Date()
  for (const { id, name, isNew, createdAt } of authorLinks) {
    if (isNew) added.authors.push(tx.insert(authors).values({ id, name, lastFirst: nameToLastFirst(name), libraryId, createdAt: now, updatedAt: now }).returning().get())
    const link = tx.insert(bookAuthors).values({ id: crypto.randomUUID(), bookId, authorId: id, createdAt }).onConflictDoNothing().returning({ id: bookAuthors.id }).get()
    if (link && !isNew) added.linkedAuthorIds.push(id)
  }
  for (const { id, name, isNew, createdAt, sequence } of seriesLinks) {
    let seriesId = id
    if (isNew) {
      const nameIgnorePrefix = getTitleIgnorePrefix(name, settings.serverSettings.sortingPrefixes)
      const created = tx.insert(series).values({ id, name, nameIgnorePrefix, libraryId, createdAt: now, updatedAt: now }).onConflictDoNothing().returning({ id: series.id }).get()
      if (created) added.series.push({ id, name })
      // Its name is unique in the library: it was created since it was looked up.
      else seriesId = tx.select({ id: series.id }).from(series).where(and(eq(series.name, name), eq(series.libraryId, libraryId))).get()!.id
    }
    tx.insert(bookSeries).values({ id: crypto.randomUUID(), bookId, seriesId, sequence, createdAt }).onConflictDoNothing().run()
  }
  return added
}

/** After the commit: filter data, `author_added`, and the authors whose book count changed. */
export function announceAdded(ctx: PortContext, libraryId: string, added: AddedRows, log: ScanLog): void {
  for (const { id, name } of added.series) ctx.filterData.addSeriesToFilterData(libraryId, name, id)
  for (const { id, name, createdAt, updatedAt } of added.authors) {
    ctx.filterData.addAuthorToFilterData(libraryId, name!, id)
    // Legacy's `toOldJSON` of an author it has just created: no asin, description or image keys.
    ctx.ports().realtime.emitter('author_added', { id, name, libraryId, addedAt: createdAt.valueOf(), updatedAt: updatedAt.valueOf() }, usersOfLibrary(libraryId))
  }
  for (const id of added.linkedAuthorIds) log.authorsNumBooksChangedIds.add(id)
}

/** One bound value, however many ids a whole library's scan collected. */
const idIn = (column: AnyColumn, ids: string[]) => sql`${column} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`

/** Emits the new book counts of the authors a scan linked or unlinked. Authors left without books are not listed: `author_removed` is about them. */
export async function emitAuthorsNumBooksUpdated(ctx: PortContext, libraryId: string, log: ScanLog): Promise<void> {
  if (!log.authorsNumBooksChangedIds.size) return
  const ids = [...log.authorsNumBooksChangedIds]
  log.authorsNumBooksChangedIds.clear()
  const counts = await ctx.db.select({ id: bookAuthors.authorId, numBooks: count() }).from(bookAuthors).where(idIn(bookAuthors.authorId, ids)).groupBy(bookAuthors.authorId)
  if (counts.length) ctx.ports().realtime.emitter('authors_num_books_updated', { libraryId, authors: counts }, usersOfLibrary(libraryId))
}

/** Deletes the authors a scan took from books when they have no book left, unless they have an asin, a description or an image. */
export async function checkAuthorsRemovedFromBooks(ctx: PortContext, libraryId: string, log: ScanLog): Promise<void> {
  const blank = (column: AnyColumn) => or(isNull(column), eq(column, ''))
  const removed = await ctx.db
    .delete(authors)
    .where(and(idIn(authors.id, log.authorsRemovedFromBooks), blank(authors.asin), blank(authors.description), blank(authors.imagePath), sql`NOT EXISTS (SELECT 1 FROM bookAuthors ba WHERE ba.authorId = ${authors.id})`))
    .returning({ id: authors.id })
  if (!removed.length) return
  for (const { id } of removed) {
    ctx.filterData.removeAuthorFromFilterData(libraryId, id)
    ctx.ports().realtime.emitter('author_removed', { id, libraryId }, usersOfLibrary(libraryId))
  }
  log.addLog(LogLevel.INFO, `Removed ${removed.length} authors`)
}

/** Deletes the series a scan took from books when they have no book left, and closes their feeds. */
export async function checkSeriesRemovedFromBooks(ctx: PortContext, libraryId: string, log: ScanLog): Promise<void> {
  const removed = await ctx.db
    .delete(series)
    .where(and(idIn(series.id, log.seriesRemovedFromBooks), sql`NOT EXISTS (SELECT 1 FROM bookSeries bs WHERE bs.seriesId = ${series.id})`))
    .returning({ id: series.id })
  if (!removed.length) return
  await ctx.deps().feeds.closeFeedsForEntityIds(removed.map(({ id }) => id))
  for (const { id } of removed) {
    ctx.filterData.removeSeriesFromFilterData(libraryId, id)
    ctx.ports().realtime.emitter('series_removed', { id, libraryId }, usersOfLibrary(libraryId))
  }
  log.addLog(LogLevel.INFO, `Removed ${removed.length} series`)
}
