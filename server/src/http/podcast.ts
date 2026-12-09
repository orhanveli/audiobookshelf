import type { MiddlewareHandler } from 'hono'
import type { AppEnv } from '../app'
import { canDelete, canUpdate, checkCanAccessLibraryItem } from '../auth/item-access'
import { logger } from '../lib/logger'
import { isPodcastMedia } from '../services/library-items'
import { sendStatus } from './send-status'

/**
 * Legacy `PodcastController.middleware`, attached per `/podcasts/:id/*` route: the item (404), a book item (500, legacy quirk), user
 * access (403), then `canDelete` for DELETE and `canUpdate` for PATCH/POST. Sets `libraryItem` (declared in `http/library-item.ts`).
 */
export const requirePodcastItem: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = c.get('user')!
  const item = await c.get('deps').libraryItems.getExpandedById(c.req.param('id')!)
  if (!item?.media) return sendStatus(c, 404)
  if (!isPodcastMedia(item.media)) return sendStatus(c, 500)
  if (!checkCanAccessLibraryItem(user, item)) return sendStatus(c, 403)

  if (c.req.method === 'DELETE' && !canDelete(user)) {
    logger.warn(`[PodcastController] User "${user.username}" attempted to delete without permission`)
    return sendStatus(c, 403)
  } else if ((c.req.method === 'PATCH' || c.req.method === 'POST') && !canUpdate(user)) {
    logger.warn(`[PodcastController] User "${user.username}" attempted to update without permission`)
    return sendStatus(c, 403)
  }

  c.set('libraryItem', item)
  await next()
}
