import type { MiddlewareHandler } from 'hono'
import type { AppEnv } from '../app'
import { canDelete, canUpdate, checkCanAccessLibraryItem } from '../auth/item-access'
import type { LibraryFileObject } from '../db/json-types'
import { logger } from '../lib/logger'
import type { LibraryItemExpanded } from '../services/library-items'
import { sendStatus } from './send-status'

declare module 'hono' {
  interface ContextVariableMap {
    /** Set by `requireLibraryItem`. */
    libraryItem?: LibraryItemExpanded
    /** Set by `requireLibraryItem` on `:fileid` routes. */
    libraryFile?: LibraryFileObject
  }
}

/**
 * Legacy `LibraryItemController.middleware`, attached per route (never with a path-wide `use`): the item (404), user access
 * (403), the `:fileid` library file (404), then the method's permission, which `/play` paths skip.
 */
export const requireLibraryItem: MiddlewareHandler<AppEnv> = async (c, next) => {
  const deps = c.get('deps')
  const user = c.get('user')!
  const item = await deps.libraryItems.getExpandedById(c.req.param('id')!)
  if (!item?.media) return sendStatus(c, 404)
  if (!checkCanAccessLibraryItem(user, item)) return sendStatus(c, 403)

  const fileId = c.req.param('fileid')
  if (fileId) {
    const libraryFile = item.libraryFiles?.find((lf) => lf.ino === fileId)
    if (!libraryFile) {
      logger.error(`[LibraryItemController] Library file "${fileId}" does not exist for library item`)
      return sendStatus(c, 404)
    }
    c.set('libraryFile', libraryFile)
  }

  // Legacy tests Express's `req.path`: the path below the `/api` mount.
  if (c.req.path.slice(`${deps.config.routerBasePath}/api`.length).includes('/play')) {
    // allow POST requests using /play and /play/:episodeId
  } else if (c.req.method === 'DELETE' && !canDelete(user)) {
    logger.warn(`[LibraryItemController] User "${user.username}" attempted to delete without permission`)
    return sendStatus(c, 403)
  } else if ((c.req.method === 'PATCH' || c.req.method === 'POST') && !canUpdate(user)) {
    logger.warn(`[LibraryItemController] User "${user.username}" attempted to update without permission`)
    return sendStatus(c, 403)
  }

  c.set('libraryItem', item)
  await next()
}
