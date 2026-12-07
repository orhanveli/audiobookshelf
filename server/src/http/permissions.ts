import type { MiddlewareHandler } from 'hono'
import type { AppEnv, UserRow } from '../app'
import { logName } from './log'
import { sendStatus } from './send-status'

/** Legacy `User.checkCanAccessLibrary`. */
export function canAccessLibrary(user: UserRow, libraryId: string): boolean {
  const perms = user.permissions as { accessAllLibraries?: boolean; librariesAccessible?: string[] } | null
  if (perms?.accessAllLibraries) return true
  if (!perms?.librariesAccessible) return false
  return perms.librariesAccessible.includes(libraryId)
}

/**
 * Legacy `LibraryController.middleware` for `/libraries/:id/*`. The order is observable: an inaccessible library is 403
 * even when it does not exist (a restricted user cannot probe ids); only then 404. Sets `c.var.library`.
 * The `limit`/`page` check is part of it too: legacy coerces with `Number`, so `abc` becomes 0 and passes.
 */
export const requireLibraryAccess: MiddlewareHandler<AppEnv> = async (c, next) => {
  const id = c.req.param('id')!
  const user = c.get('user')!
  if (!canAccessLibrary(user, id)) {
    console.warn(`[LibraryController] Library ${logName(id)} not accessible to user ${logName(user.username!)}`)
    return sendStatus(c, 403)
  }

  const library = await c.get('deps').libraries.findByIdWithFolders(id)
  if (!library) return c.body('Library not found', 404, { 'content-type': 'text/html; charset=utf-8' })
  c.set('library', library)

  for (const key of ['limit', 'page']) {
    const values = c.req.queries(key)
    // shortcut: a repeated key is an array in Express and always coerces to 0, so it passes; `limit[]=` / `limit[0]=` (qs arrays) are not read, so legacy's 400 is a 200 here. Upgrade when a qs-style query parser lands.
    if (!values || values.length > 1) continue
    const n = Number(values[0])
    const value = Number.isNaN(n) ? 0 : n
    if (!Number.isInteger(value) || value < 0) return c.body(`Invalid request. ${key} must be a positive integer`, 400, { 'content-type': 'text/html; charset=utf-8' })
  }
  await next()
}
