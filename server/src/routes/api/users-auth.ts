import { Hono, type Context } from 'hono'
import type { AppEnv } from '../../app'
import type { AppDeps } from '../../deps'
import { checkCanAccessLibraryItem } from '../../auth/item-access'
import { readCookie, REFRESH_COOKIE, setRefreshCookie } from '../../http/cookies'
import { json } from '../../http/json'
import { qsQuery } from '../../http/query'
import { sendStatus } from '../../http/send-status'
import { createAuthRateLimiter } from '../../auth/rate-limit'
import type { UserRow } from '../../db/schema'
import { logger } from '../../lib/logger'
import { clientOf } from '../auth'
import { playbackSessionToJSON, type OpenPlaybackSession } from '../../serializers/playback-session'
import { loadUserMediaProgress, oldUserJson, userLoginResponse } from '../../serializers/user'
import { mediaProgressToOldJSON } from '../../serializers/media-progress'
import { findOldMediaProgress, toNumber } from '../../services/users-auth/me'
import { isUUID } from '../../services/users-auth/account'
import type { ProgressPayload } from '../../services/users-auth/progress'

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
  /** `req.user.toOldJSONForBrowser()`, progress read back from the table (porting/users-auth.md, M2). */
  const userJson = async (user: UserRow) => oldUserJson(user, await loadUserMediaProgress(deps, user.id))
  /** Legacy `SocketAuthority.clientEmitter(req.user.id, 'user_updated', req.user.toOldJSONForBrowser())`. */
  const emitUserUpdated = async (user: UserRow) => deps.ports.realtime.clientEmitter(user.id, 'user_updated', await userJson(user))
  /** `res.status(n).send(text)`. */
  const sendText = (c: Context<AppEnv>, text: string, status: 400 | 403 | 404) => c.body(text, status, { 'content-type': 'text/html; charset=utf-8' })
  /** Legacy `getPasswordChangeRateLimiter`: the `rateLimitAuth` settings, one bucket per user (UNKNOWN_USER_KEY without one). */
  const passwordChangeLimiter = createAuthRateLimiter(deps.config.rateLimitAuth, `${deps.config.routerBasePath}/api`, (c) => c.get('user')?.id ?? 'unknown-user')
  /** The request's progress row, as legacy's `req.user.mediaProgresses.find((mp) => mp.id === id)`. */
  const ownProgress = async (user: UserRow, id: string) => (await loadUserMediaProgress(deps, user.id)).find((mp) => mp.id === id)
  /** Legacy bookmark routes' lookup: 404 without the item, 403 (logged) without access. */
  const bookmarkItem = async (c: Context<AppEnv>, action: string) => {
    const user = c.get('user')!
    const item = await deps.libraryItems.getExpandedById(c.req.param('id')!)
    if (!item) return sendStatus(c, 404)
    if (!checkCanAccessLibraryItem(user, item)) {
      logger.error(`[MeController] User "${user.username}" attempted to ${action} bookmark for library item "${c.req.param('id')}" without access`)
      return sendStatus(c, 403)
    }
    return null
  }
  /** Legacy `isNullOrNaN(time)` / `!title || typeof title !== 'string'` checks of the bookmark body. */
  const bookmarkBody = (c: Context<AppEnv>, action: string): { time: unknown; title: string } | Response => {
    const { time, title } = c.get('body') as { time?: unknown; title?: unknown }
    if (time === null || isNaN(time as number)) {
      logger.error(`[MeController] ${action}Bookmark invalid time`, time)
      return sendText(c, 'Invalid time', 400)
    }
    if (!title || typeof title !== 'string') {
      logger.error(`[MeController] ${action}Bookmark invalid title`, title)
      return sendText(c, 'Invalid title', 400)
    }
    return { time, title }
  }
  const seriesContinueListening = (hidden: boolean) => async (c: Context<AppEnv>) => {
    const user = c.get('user')!
    const id = c.req.param('id')!
    if (!area().account.seriesExists(id)) {
      logger.error(`[MeController] ${hidden ? 'removeSeriesFromContinueListening' : 'readdSeriesFromContinueListening'}: Series ${id} not found`)
      return sendStatus(c, 404)
    }
    if (area().account.setSeriesHidden(user, id, hidden)) await emitUserUpdated(user)
    return json(c, await userJson(user))
  }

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
      .delete('/me/sessions/:id', async (c) => {
        const user = c.get('user')!
        if (user.type === 'guest') return sendStatus(c, 403)
        if (!isUUID(c.req.param('id'))) return sendStatus(c, 400)
        return sendStatus(c, area().account.deleteSession(user, c.req.param('id')) ? 200 : 404)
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
        const listeningSessions = await area().listening.getUserListeningSessions(c.get('user')!.id)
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
      .get('/me/listening-stats', async (c) => json(c, await area().listening.getUserListeningStats(c.get('user')!.id)))
      .get('/me/progress/:id/remove-from-continue-listening', async (c) => {
        const user = c.get('user')!
        const progress = await ownProgress(user, c.req.param('id'))
        if (!progress) return sendStatus(c, 404)
        // Already hidden
        if (progress.hideFromContinueListening) return json(c, await userJson(user))
        area().progress.hideFromContinueListening(progress.id)
        await emitUserUpdated(user)
        return json(c, await userJson(user))
      })
      .get('/me/progress/:id/:episodeId?', async (c) => {
        const user = c.get('user')!
        const progress = findOldMediaProgress(await loadUserMediaProgress(deps, user.id), c.req.param('id'), c.req.param('episodeId') || null)
        if (!progress) return sendStatus(c, 404)
        return json(c, progress)
      })
      .patch('/me/progress/batch/update', async (c) => {
        const user = c.get('user')!
        const itemProgressPayloads = c.get('body') as unknown as ProgressPayload[]
        if (!itemProgressPayloads?.length) return sendText(c, 'Missing request payload', 400)
        let hasUpdated = false
        for (const itemProgress of Array.from(itemProgressPayloads)) {
          // Legacy reads fields off a null entry and fails the whole request; here it is one more failed entry.
          const result = await area().progress.createUpdateFromPayload(user, itemProgress ?? {})
          if ('error' in result) {
            logger.error(`[MeController] batchUpdateMediaProgress: ${result.error}`)
            continue
          }
          hasUpdated = true
        }
        if (hasUpdated) await emitUserUpdated(user)
        return sendStatus(c, 200)
      })
      .patch('/me/progress/:libraryItemId/:episodeId?', async (c) => {
        const user = c.get('user')!
        const payload: ProgressPayload = { ...c.get('body'), libraryItemId: c.req.param('libraryItemId'), episodeId: c.req.param('episodeId') }
        const result = await area().progress.createUpdateFromPayload(user, payload)
        if ('error' in result) return c.body(result.error, result.statusCode as 400 | 403 | 404, { 'content-type': 'text/html; charset=utf-8' })
        await emitUserUpdated(user)
        return sendStatus(c, 200)
      })
      .delete('/me/progress/:id', async (c) => {
        const user = c.get('user')!
        // Verify the media progress belongs to the current user
        const progress = await ownProgress(user, c.req.param('id'))
        if (!progress) {
          logger.error(`[MeController] Media progress not found or does not belong to user "${user.username}"`)
          return sendStatus(c, 404)
        }
        area().progress.remove(progress.id)
        await emitUserUpdated(user)
        return sendStatus(c, 200)
      })
      .post('/me/item/:id/bookmark', async (c) => {
        const denied = await bookmarkItem(c, 'create')
        if (denied) return denied
        const body = bookmarkBody(c, 'create')
        if (body instanceof Response) return body
        const user = c.get('user')!
        const bookmark = area().bookmarks.create(user, c.req.param('id'), body.time, body.title)
        await emitUserUpdated(user)
        return json(c, { ...bookmark })
      })
      .patch('/me/item/:id/bookmark', async (c) => {
        const denied = await bookmarkItem(c, 'update')
        if (denied) return denied
        const body = bookmarkBody(c, 'update')
        if (body instanceof Response) return body
        const user = c.get('user')!
        const bookmark = area().bookmarks.update(user, c.req.param('id'), body.time, body.title)
        if (!bookmark) {
          logger.error(`[MeController] updateBookmark not found for library item id "${c.req.param('id')}" and time "${body.time}"`)
          return sendStatus(c, 404)
        }
        await emitUserUpdated(user)
        return json(c, { ...bookmark })
      })
      .delete('/me/item/:id/bookmark/:time', async (c) => {
        const denied = await bookmarkItem(c, 'remove')
        if (denied) return denied
        const user = c.get('user')!
        const time = Number(c.req.param('time'))
        if (isNaN(time)) return sendText(c, 'Invalid time', 400)
        if (!area().bookmarks.find(user, c.req.param('id'), time)) {
          logger.error('[MeController] removeBookmark not found')
          return sendStatus(c, 404)
        }
        area().bookmarks.remove(user, c.req.param('id'), time)
        await emitUserUpdated(user)
        return sendStatus(c, 200)
      })
      .patch('/me/password', passwordChangeLimiter, async (c) => {
        const user = c.get('user')!
        if (user.type === 'guest') {
          logger.error(`[MeController] Guest user "${user.username}" attempted to change password`)
          return sendStatus(c, 403)
        }
        const { password, newPassword } = c.get('body') as { password?: unknown; newPassword?: unknown }
        if ((typeof password !== 'string' && password !== null) || (typeof newPassword !== 'string' && newPassword !== null)) {
          return sendText(c, 'Missing or invalid password or new password', 400)
        }
        const result = await area().account.changePassword(user, password, newPassword)
        if ('error' in result) return sendText(c, result.error, 400)

        const headerToken = c.req.header('x-refresh-token')
        const shouldReturnTokens = !!headerToken
        // Legacy reads the cookie first, then the header (an empty cookie falls back, as `||` does).
        const newTokens = await deps.tokens.invalidateJwtSessionsForUser(user, user.id, readCookie(c, REFRESH_COOKIE) || headerToken, clientOf(c))
        if (newTokens?.accessToken) {
          setRefreshCookie(c, newTokens.refreshToken, deps.config.refreshTokenExpiry)
          logger.info(`[MeController] Invalidated other JWT sessions for user ${user.username} after password change`)
          if (shouldReturnTokens) return json(c, { success: true, user: { accessToken: newTokens.accessToken, refreshToken: newTokens.refreshToken } })
        } else {
          logger.info(`[MeController] Invalidated all JWT sessions for user ${user.username} after password change`)
        }
        return sendStatus(c, 200)
      })
      .get('/me/items-in-progress', async (c) => {
        const user = c.get('user')!
        const raw = qsQuery(c).limit
        const limit = !Number.isNaN(Number(raw)) ? Number(raw) || 25 : 25
        const libraryItems = await area().me.getItemsInProgress(user, await loadUserMediaProgress(deps, user.id), limit)
        return json(c, { libraryItems })
      })
      .get('/me/series/:id/remove-from-continue-listening', seriesContinueListening(true))
      .get('/me/series/:id/readd-to-continue-listening', seriesContinueListening(false))
      .get('/me/stats/year/:year', async (c) => {
        const year = Number(c.req.param('year'))
        if (isNaN(year) || year < 2000 || year > 9999) {
          logger.error(`[MeController] Invalid year "${year}"`)
          return c.body('Invalid year', 400, { 'content-type': 'text/html; charset=utf-8' })
        }
        return json(c, await area().getStatsForYear(c.get('user')!.id, year))
      })
      .post('/me/ereader-devices', async (c) => {
        const user = c.get('user')!
        if (!user.permissions?.createEreader) {
          logger.warn(`[MeController] User "${user.username}" attempted to update e-reader devices without permission`)
          return sendStatus(c, 403)
        }
        const result = await area().account.updateEReaderDevices(user, c.get('body'))
        if ('error' in result) return sendText(c, result.error, 400)
        if (result.changed) deps.ports.realtime.clientEmitter(user.id, 'ereader-devices-updated', { ereaderDevices: result.ereaderDevices })
        return json(c, { ereaderDevices: result.ereaderDevices })
      })
      .post('/authorize', async (c) => json(c, await userLoginResponse(c.get('user')!, deps)))
  )
}
