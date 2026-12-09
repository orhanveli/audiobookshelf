import { eq } from 'drizzle-orm'
import type { MiddlewareHandler } from 'hono'
import type { AppEnv } from '../app'
import { canDelete, canUpdate } from '../auth/item-access'
import { canAccessLibrary } from '../auth/library-access'
import { authors, type AuthorRow } from '../db/schema'
import { logger } from '../lib/logger'
import { sendStatus } from './send-status'

declare module 'hono' {
  interface ContextVariableMap {
    /** Set by `requireAuthor`. */
    author?: AuthorRow
  }
}

/**
 * Legacy `AuthorController.middleware`, attached per route: the author (404), library access (404, not 403), then the method's
 * permission (`DELETE` needs `delete`, `PATCH` and `POST` need `update`).
 */
export const requireAuthor: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = c.get('user')!
  const author = (await c.get('deps').db.select().from(authors).where(eq(authors.id, c.req.param('id')!)).limit(1))[0]
  if (!author) return sendStatus(c, 404)
  if (!canAccessLibrary(user, author.libraryId!)) return sendStatus(c, 404)

  if (c.req.method === 'DELETE' && !canDelete(user)) {
    logger.warn(`[AuthorController] User "${user.username}" attempted to delete without permission`)
    return sendStatus(c, 403)
  } else if ((c.req.method === 'PATCH' || c.req.method === 'POST') && !canUpdate(user)) {
    logger.warn(`[AuthorController] User "${user.username}" attempted to update without permission`)
    return sendStatus(c, 403)
  }

  c.set('author', author)
  await next()
}
