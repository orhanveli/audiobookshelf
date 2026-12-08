import { and, eq, inArray, sql, type SQL } from 'drizzle-orm'
import type { Db } from '../../db'
import { authors, bookAuthors, books } from '../../db/schema'
import { authorToOldJSONExpanded } from '../../serializers/author'
import type { TextSearch } from './library-item-filters'

// Legacy `utils/queries/authorFilters.js`.

/** Legacy `getAuthorsTotalCount`. */
export const getAuthorsTotalCount = (db: Db, libraryId: string): Promise<number> => db.$count(authors, eq(authors.libraryId, libraryId))

/** Legacy `getAuthorsWithCount`: the authors with the most books (same SQL as Sequelize's, so ties fall as legacy's plan does). */
export async function getAuthorsWithCount(db: Db, libraryId: string, limit: number): Promise<Array<{ id: string; name: string | null; count: number }>> {
  return db.all<{ id: string; name: string | null; count: number }>(
    sql`SELECT "bookAuthors"."authorId" AS id, "author"."name" AS name, COUNT("authorId") AS count FROM "bookAuthors" INNER JOIN "authors" AS "author" ON "bookAuthors"."authorId" = "author"."id" AND "author"."libraryId" = ${libraryId} GROUP BY "authorId", "author"."id" ORDER BY count DESC LIMIT ${limit}`
  )
}

/**
 * Legacy `authorFilters.search`: authors whose name matches, each with `numBooks`. With `bookPermission` (fixed legacy leak, P2-R21)
 * `numBooks` counts only books the user may see, and an author who has books but none of them visible is left out.
 */
export async function searchAuthors(db: Db, libraryId: string, query: TextSearch, limit: number, offset: number, bookPermission?: SQL) {
  const visible = bookPermission ? sql` AND ba.bookId IN (SELECT id FROM books WHERE ${bookPermission})` : sql``
  const numBooks = sql<number>`(SELECT count(*) FROM bookAuthors ba WHERE ba.authorId = ${authors}.id${visible})`
  const hasVisibleOrNone = bookPermission ? sql`(${numBooks} > 0 OR NOT EXISTS (SELECT 1 FROM bookAuthors ba WHERE ba.authorId = ${authors}.id))` : undefined
  const rows = await db
    .select({ author: authors, numBooks })
    .from(authors)
    .where(and(query.match(authors.name), eq(authors.libraryId, libraryId), hasVisibleOrNone))
    .orderBy(sql`${authors}.rowid`)
    .limit(limit)
    .offset(offset)
  return rows.map((r) => authorToOldJSONExpanded(r.author, r.numBooks))
}

const DAY_MS = 24 * 60 * 60 * 1000

/** Per author in `rows`: how many of their books pass `bookPermission` (the `include` of legacy's author queries, whose `where` is the permission). */
async function permittedBookCounts(db: Db, authorIds: string[], bookPermission: SQL | undefined): Promise<Map<string, number>> {
  const counts = new Map<string, number>()
  if (!authorIds.length) return counts
  const rows = await db
    .select({ authorId: bookAuthors.authorId, n: sql<number>`count(*)` })
    .from(bookAuthors)
    .innerJoin(books, and(eq(books.id, bookAuthors.bookId), bookPermission))
    .where(inArray(bookAuthors.authorId, authorIds))
    .groupBy(bookAuthors.authorId)
  for (const row of rows) counts.set(row.authorId!, row.n)
  return counts
}

/** Legacy `getNewestAuthors`: authors created in the last 60 days with at least one book the user may see, newest first. */
export async function getNewestAuthors(db: Db, libraryId: string, bookPermission: SQL | undefined, limit: number): Promise<{ authors: Array<ReturnType<typeof authorToOldJSONExpanded>>; count: number }> {
  const visible = sql`EXISTS (SELECT 1 FROM bookAuthors ba INNER JOIN books b ON b.id = ba.bookId WHERE ba.authorId = ${authors}.id${bookPermission ? sql` AND b.id IN (SELECT id FROM books WHERE ${bookPermission})` : sql``})`
  const where = and(eq(authors.libraryId, libraryId), sql`${authors.createdAt} >= ${new Date(Date.now() - 60 * DAY_MS)}`, visible)
  const rows = await db.select().from(authors).where(where).orderBy(sql`${authors}.createdAt DESC`, sql`${authors}.rowid`).limit(limit)
  const [counted] = await db.select({ n: sql<number>`count(distinct ${authors.id})` }).from(authors).where(where)
  const counts = await permittedBookCounts(db, rows.map((r) => r.id), bookPermission)
  return { authors: rows.map((a) => authorToOldJSONExpanded(a, counts.get(a.id) ?? 0)), count: counted?.n ?? 0 }
}

/**
 * Legacy `LibraryController.getAuthors` query: the library's authors with the number of books the user may see; authors with none only
 * for `includeEmpty` (admins). `order` is the SQL sort (none: row order), `limit`/`offset` undefined for no paging.
 */
export async function getLibraryAuthors(db: Db, libraryId: string, bookPermission: SQL | undefined, includeEmpty: boolean, order: SQL | undefined, limit: number | undefined, offset: number | undefined) {
  const visible = includeEmpty ? undefined : sql`EXISTS (SELECT 1 FROM bookAuthors ba INNER JOIN books b ON b.id = ba.bookId WHERE ba.authorId = ${authors}.id${bookPermission ? sql` AND b.id IN (SELECT id FROM books WHERE ${bookPermission})` : sql``})`
  const where = and(eq(authors.libraryId, libraryId), visible)
  const query = db
    .select()
    .from(authors)
    .where(where)
    .orderBy(...(order ? [order] : []), sql`${authors}.rowid`)
    .$dynamic()
  const rows = await (limit === undefined ? query : query.limit(limit).offset(offset ?? 0))
  const [counted] = await db.select({ n: sql<number>`count(distinct ${authors.id})` }).from(authors).where(where)
  const counts = await permittedBookCounts(db, rows.map((r) => r.id), bookPermission)
  return { authors: rows.map((a) => ({ ...authorToOldJSONExpanded(a, counts.get(a.id) ?? 0), lastFirst: a.lastFirst })), count: counted?.n ?? 0 }
}
