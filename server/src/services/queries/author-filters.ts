import { and, eq, sql, type SQL } from 'drizzle-orm'
import type { Db } from '../../db'
import { authors } from '../../db/schema'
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
