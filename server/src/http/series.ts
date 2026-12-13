import { eq } from 'drizzle-orm'
import type { MiddlewareHandler } from 'hono'
import type { AppEnv } from '../app'
import { canDelete, canUpdate } from '../auth/item-access'
import { canAccessLibrary } from '../auth/library-access'
import { series as seriesTable, type SeriesRow } from '../db/schema'
import { logger } from '../lib/logger'
import { getLibraryItemsForSeries, type FilteredLibraryItem } from '../services/queries/library-items-book-filters'
import { sendStatus } from './send-status'

declare module 'hono' {
  interface ContextVariableMap {
    /** Set by `requireSeries`. */
    series?: SeriesRow
    /** Set by `requireSeries`: the series' books the user may see (legacy `req.libraryItemsInSeries`). */
    libraryItemsInSeries?: FilteredLibraryItem[]
  }
}

/**
 * Legacy `SeriesController.middleware`, attached per route: the series (404), library access (404), at least one book the user
 * may see (404), then the method's permission (`DELETE` needs `delete`, `PATCH` and `POST` need `update`).
 */
export const requireSeries: MiddlewareHandler<AppEnv> = async (c, next) => {
  const deps = c.get('deps')
  const user = c.get('user')!
  const series = (await deps.db.select().from(seriesTable).where(eq(seriesTable.id, c.req.param('id')!)).limit(1))[0]
  if (!series) return sendStatus(c, 404)
  if (!canAccessLibrary(user, series.libraryId!)) {
    logger.warn(`[SeriesController] User "${user.username}" attempted to access series "${series.id}" without access to the library`)
    return sendStatus(c, 404)
  }

  const libraryItems = await getLibraryItemsForSeries(deps.db, series, user)
  if (!libraryItems.length) {
    logger.warn(`[SeriesController] User "${user.username}" attempted to access series "${series.id}" with no accessible books`)
    return sendStatus(c, 404)
  }

  if (c.req.method === 'DELETE' && !canDelete(user)) {
    logger.warn(`[SeriesController] User "${user.username}" attempted to delete without permission`)
    return sendStatus(c, 403)
  } else if ((c.req.method === 'PATCH' || c.req.method === 'POST') && !canUpdate(user)) {
    logger.warn(`[SeriesController] User "${user.username}" attempted to update without permission`)
    return sendStatus(c, 403)
  }

  c.set('series', series)
  c.set('libraryItemsInSeries', libraryItems)
  await next()
}
