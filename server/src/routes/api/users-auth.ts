import { Hono } from 'hono'
import type { AppEnv } from '../../app'
import type { AppDeps } from '../../deps'
import { checkCanAccessLibraryItem } from '../../auth/item-access'
import { readCookie, REFRESH_COOKIE } from '../../http/cookies'
import { json } from '../../http/json'
import { qsQuery } from '../../http/query'
import { sendStatus } from '../../http/send-status'
import { logger } from '../../lib/logger'
import { playbackSessionToJSON, type OpenPlaybackSession } from '../../serializers/playback-session'
import { loadUserMediaProgress, oldUserJson, userLoginResponse } from '../../serializers/user'
import { mediaProgressToOldJSON } from '../../serializers/media-progress'
import { findOldMediaProgress, toNumber } from '../../services/users-auth/me'

/** Legacy `MeController.getListeningSessions` / `getItemListeningSessions` paging: a slice of the whole list. */
function sessionsPage(listeningSessions: OpenPlaybackSession[], query: Record<string, unknown>) {
  const itemsPerPage = toNumber(query.itemsPerPage, 10) || 10
  const page = toNumber(query.page, 0)
  const start = page * itemsPerPage
  return {
    total: listeningSessions.length,
    numPages: Math.ceil(listeningSessions.length / itemsPerPage),
    page,
    itemsPerPage,
    sessions: listeningSessions.slice(start, start + itemsPerPage).map(playbackSessionToJSON)
  }
}

/**
 * A3 users and auth: `/me`, `/users`, `/api-keys`, `/auth-settings`. Pre-mounted in `routes/api/index.ts` (S4). Ported from legacy
 * `MeController`, `MiscController.authorize`; routes in legacy `ApiRouter` order.
 */
export function usersAuthRoutes(deps: AppDeps): Hono<AppEnv> {
  const area = () => deps.areas.usersAuth

  return (
    new Hono<AppEnv>()
      .get('/me', async (c) => {
        const user = c.get('user')!
        return json(c, oldUserJson(user, await loadUserMediaProgress(deps, user.id)))
      })
      .get('/me/sessions', async (c) => {
        const user = c.get('user')!
        const query = qsQuery(c)
        const page = Math.max(0, toNumber(query.page, 0))
        const itemsPerPage = Math.max(1, toNumber(query.itemsPerPage, 10))
        if (user.type === 'guest') return json(c, { sessions: [], total: 0, numPages: 0, page, itemsPerPage })
        // Express's `req.headers[...]` holds the raw header; an empty cookie falls back to it like legacy's `||`.
        const refreshToken = readCookie(c, REFRESH_COOKIE) || c.req.header('x-refresh-token')
        return json(c, await area().me.getSessions(user.id, refreshToken, page, itemsPerPage))
      })
      .get('/me/progress', async (c) => {
        const user = c.get('user')!
        return json(c, { mediaProgress: (await loadUserMediaProgress(deps, user.id)).map(mediaProgressToOldJSON) })
      })
      .get('/me/bookmarks', (c) => {
        const bookmarks = c.get('user')!.bookmarks
        return json(c, { bookmarks: Array.isArray(bookmarks) ? bookmarks.map((b) => ({ ...b })) : [] })
      })
      .get('/me/bookmarks/:libraryItemId', async (c) => {
        const user = c.get('user')!
        const libraryItemId = c.req.param('libraryItemId')
        const item = await deps.libraryItems.getExpandedById(libraryItemId)
        if (!item) return sendStatus(c, 404)
        if (!checkCanAccessLibraryItem(user, item)) {
          logger.error(`[MeController] User "${user.username}" attempted to access bookmarks for library item "${libraryItemId}" without access`)
          return sendStatus(c, 403)
        }
        const bookmarks = Array.isArray(user.bookmarks) ? user.bookmarks.filter((b) => b.libraryItemId === item.id).map((b) => ({ ...b })) : []
        return json(c, { bookmarks })
      })
      .get('/me/listening-sessions', async (c) => {
        const listeningSessions = await area().getUserListeningSessions(c.get('user')!.id)
        return json(c, sessionsPage(listeningSessions, qsQuery(c)))
      })
      .get('/me/item/listening-sessions/:libraryItemId/:episodeId?', async (c) => {
        const user = c.get('user')!
        const libraryItemId = c.req.param('libraryItemId')
        const item = await deps.libraryItems.getExpandedById(libraryItemId)
        const episode = await area().me.findEpisode(c.req.param('episodeId'))
        if (!item || (item.mediaType === 'podcast' && !episode)) {
          logger.error(`[MeController] Media item not found for library item id "${libraryItemId}"`)
          return sendStatus(c, 404)
        }
        if (!checkCanAccessLibraryItem(user, item)) {
          logger.error(`[MeController] User "${user.username}" attempted to access listening sessions for library item "${libraryItemId}" without access`)
          return sendStatus(c, 403)
        }
        // Legacy uses any episode found by id, also for a book.
        const mediaItemId = episode?.id || item.mediaId!
        return json(c, sessionsPage(await area().listening.getUserItemListeningSessions(user.id, mediaItemId), qsQuery(c)))
      })
      .get('/me/listening-stats', async (c) => json(c, await area().getUserListeningStats(c.get('user')!.id)))
      .get('/me/progress/:id/:episodeId?', async (c) => {
        const user = c.get('user')!
        const progress = findOldMediaProgress(await loadUserMediaProgress(deps, user.id), c.req.param('id'), c.req.param('episodeId') || null)
        if (!progress) return sendStatus(c, 404)
        return json(c, progress)
      })
      .get('/me/items-in-progress', async (c) => {
        const user = c.get('user')!
        const raw = qsQuery(c).limit
        const limit = !Number.isNaN(Number(raw)) ? Number(raw) || 25 : 25
        const libraryItems = await area().me.getItemsInProgress(user, await loadUserMediaProgress(deps, user.id), limit)
        return json(c, { libraryItems })
      })
      .get('/me/stats/year/:year', async (c) => {
        const year = Number(c.req.param('year'))
        if (isNaN(year) || year < 2000 || year > 9999) {
          logger.error(`[MeController] Invalid year "${year}"`)
          return c.body('Invalid year', 400, { 'content-type': 'text/html; charset=utf-8' })
        }
        return json(c, await area().getStatsForYear(c.get('user')!.id, year))
      })
      .post('/authorize', async (c) => json(c, await userLoginResponse(c.get('user')!, deps)))
  )
}
