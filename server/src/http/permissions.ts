import type { MiddlewareHandler } from 'hono'
import type { AppEnv } from '../app'
import { canAccessLibrary } from '../auth/library-access'
import { logger } from '../lib/logger'
import { qsQuery } from './query'
import { sendStatus } from './send-status'

/**
 * Legacy `LibraryController.middleware` for `/libraries/:id/*`. The order is observable: an inaccessible library is 403
 * even when it does not exist (a restricted user cannot probe ids); only then 404. Sets `c.var.library`.
 * The `limit`/`page` check is part of it too: legacy coerces with `Number`, so `abc` becomes 0 and passes. Handlers still coerce again (nothing is written back to the query).
 */
export const requireLibraryAccess: MiddlewareHandler<AppEnv> = async (c, next) => {
  const id = c.req.param('id')!
  const user = c.get('user')!
  if (!canAccessLibrary(user, id)) {
    logger.warn(`[LibraryController] Library ${id} not accessible to user ${user.username}`)
    return sendStatus(c, 403)
  }

  const library = await c.get('deps').libraries.findByIdWithFolders(id)
  if (!library) return c.body('Library not found', 404, { 'content-type': 'text/html; charset=utf-8' })
  c.set('library', library)

  // `qsQuery` is what Express's `req.query` holds: `limit[]=-1` is the array ['-1'], and Number(['-1']) is -1 (legacy's 400)
  const query = qsQuery(c)
  for (const key of ['limit', 'page']) {
    const raw = query[key]
    if (raw === undefined) continue
    const value = !isNaN(raw as number) ? Number(raw) : 0
    if (!Number.isInteger(value) || value < 0) return c.body(`Invalid request. ${key} must be a positive integer`, 400, { 'content-type': 'text/html; charset=utf-8' })
  }
  await next()
}
