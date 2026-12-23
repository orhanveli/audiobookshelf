import { Hono, type Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { AppEnv } from '../../app'
import type { AppDeps } from '../../deps'
import { checkCanAccessLibraryItem, isAdminOrUp } from '../../auth/item-access'
import { readCookie, REFRESH_COOKIE, setRefreshCookie } from '../../http/cookies'
import { json } from '../../http/json'
import { qsQuery } from '../../http/query'
import { sendStatus } from '../../http/send-status'
import { createAuthRateLimiter } from '../../auth/rate-limit'
import type { UserRow } from '../../db/schema'
import { logger } from '../../lib/logger'
import { clientOf } from '../auth'
import { playbackSessionToJSON, type OpenPlaybackSession } from '../../serializers/playback-session'
import { loadUserMediaProgress, userToOldJSONForBrowser, userLoginResponse } from '../../serializers/user'
import { mediaProgressToOldJSON } from '../../serializers/media-progress'
import { findOldMediaProgress } from '../../services/users-auth/me'
import { isUUID, toNumber } from '../../lib/legacy-utils'
import { createUpdateMediaProgress } from '../../services/media-progress'

/** A progress update body as clients send it (legacy `ProgressUpdatePayload`); any JSON. */
type ProgressPayload = Record<string, any>

/** Legacy `MeController.getListeningSessions` / `getItemListeningSessions` paging: a slice of the whole list. */
function sessionsPage(listeningSessions: OpenPlaybackSession[], query: Record<string, unknown>, toJSON: (s: OpenPlaybackSession) => object = playbackSessionToJSON) {
  // `toNumber` is null only for a null fallback: `!` below is safe.
  const itemsPerPage = toNumber(query.itemsPerPage, 10)! || 10
  const page = toNumber(query.page, 0)!
  const start = page * itemsPerPage
  return {
    total: listeningSessions.length,
    numPages: Math.ceil(listeningSessions.length / itemsPerPage),
    page,
    itemsPerPage,
    sessions: listeningSessions.slice(start, start + itemsPerPage).map(toJSON)
  }
}

/**
 * A3 users and auth: `/me`, `/users`, `/api-keys`, `/auth-settings`. Pre-mounted in `routes/api/index.ts` (S4). Ported from legacy
 * `MeController`, `UserController`, `ApiKeyController`, `MiscController.authorize`; routes in legacy `ApiRouter` order
 * (`/users/online` is A4's, mounted before this router).
 */
export function usersAuthRoutes(deps: AppDeps): Hono<AppEnv> {
  const area = () => deps.areas.usersAuth
  /** `req.user.toOldJSONForBrowser()`, progress read back from the table (porting/users-auth.md, M2). */
  const userJson = async (user: UserRow) => userToOldJSONForBrowser(user, await loadUserMediaProgress(deps, user.id))
  /** Legacy `SocketAuthority.clientEmitter(req.user.id, 'user_updated', req.user.toOldJSONForBrowser())`. */
  const emitUserUpdated = async (user: UserRow) => deps.ports.realtime.clientEmitter(user.id, 'user_updated', await userJson(user))
  /** `res.status(n).send(text)`. */
  const sendText = (c: Context<AppEnv>, text: string, status: ContentfulStatusCode) => c.body(text, status, { 'content-type': 'text/html; charset=utf-8' })
  /** Legacy `getPasswordChangeRateLimiter`: the `rateLimitAuth` settings, one bucket per user (UNKNOWN_USER_KEY without one). */
  const passwordChangeLimiter = createAuthRateLimiter(deps.config.rateLimitAuth, `${deps.config.routerBasePath}/api`, (c) => c.get('user')?.id ?? 'unknown-user')
  /** The request's progress row, as legacy's `req.user.mediaProgresses.find((mp) => mp.id === id)`. */
  const ownProgress = async (user: UserRow, id: string) => (await loadUserMediaProgress(deps, user.id)).find((mp) => mp.id === id)
  /** Legacy bookmark routes' lookup: 404 without the item, 403 (logged) without access. Removing goes on without the item: it is the user's own list (upstream #5495). */
  const bookmarkItem = async (c: Context<AppEnv>, action: string) => {
    const user = c.get('user')!
    const item = await deps.libraryItems.getExpandedById(c.req.param('id')!)
    if (!item) return action === 'remove' ? null : sendStatus(c, 404)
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
  /**
   * Legacy `UserController.middleware`: a non-admin only reaches its own `:id`, and never with PATCH, POST or DELETE; then the `:id`
   * user (404 when unknown). Answers the response to send, else the `:id` user (null on `/users`).
   */
  const userTarget = async (c: Context<AppEnv>): Promise<Response | UserRow | null> => {
    const actor = c.get('user')!
    const id = c.req.param('id')
    if (!isAdminOrUp(actor) && actor.id !== id) return sendStatus(c, 403)
    if (['PATCH', 'POST', 'DELETE'].includes(c.req.method) && !isAdminOrUp(actor)) return sendStatus(c, 403)
    if (!id) return null
    return (await deps.users.getById(id)) ?? sendStatus(c, 404)
  }
  /** Legacy `ApiKeyController.middleware`. */
  const apiKeyAccess = (c: Context<AppEnv>): Response | null => {
    const actor = c.get('user')!
    if (isAdminOrUp(actor)) return null
    logger.error(`[ApiKeyController] Non-admin user "${actor.username}" attempting to access api keys`)
    return sendStatus(c, 403)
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
      .post('/users', async (c) => {
        const target = await userTarget(c)
        if (target instanceof Response) return target
        const result = await area().usersAdmin.create(c.get('body'))
        if ('status' in result) return sendText(c, result.error!, result.status)
        const user = userToOldJSONForBrowser(result.user, [])
        deps.ports.realtime.adminEmitter('user_added', user)
        return json(c, { user })
      })
      .get('/users', async (c) => {
        const target = await userTarget(c)
        if (target instanceof Response) return target
        const actor = c.get('user')!
        if (!isAdminOrUp(actor)) return sendStatus(c, 403)
        const include = qsQuery(c).include
        // Legacy calls `.split` on a repeated or nested `include` and the process exits; here it is ignored (porting/users-auth.md).
        const includes = (typeof include === 'string' ? include : '').split(',').map((i) => i.trim())
        return json(c, { users: await area().usersAdmin.list(actor.type !== 'root', includes.includes('latestSession')) })
      })
      .get('/users/:id', async (c) => {
        const target = await userTarget(c)
        if (target instanceof Response) return target
        const actor = c.get('user')!
        if (!isAdminOrUp(actor)) {
          logger.error(`Non-admin user "${actor.username}" attempted to get user`)
          return sendStatus(c, 403)
        }
        return json(c, await area().usersAdmin.findOne(target!, actor.type !== 'root'))
      })
      .patch('/users/:id', async (c) => {
        const target = await userTarget(c)
        if (target instanceof Response) return target
        const actor = c.get('user')!
        // Legacy reads the cookie first, then the header (an empty cookie falls back, as `||` does).
        const refreshToken = readCookie(c, REFRESH_COOKIE) || c.req.header('x-refresh-token')
        const result = await area().usersAdmin.update(target!, c.get('body'), actor, refreshToken, clientOf(c))
        if ('status' in result) return result.error ? sendText(c, result.error, result.status) : sendStatus(c, result.status)
        // Legacy's rotation sets the cookie of the acting user's own session; this endpoint returns no tokens.
        if (result.tokens) setRefreshCookie(c, result.tokens.refreshToken, deps.config.refreshTokenExpiry)
        if (result.hasUpdates) deps.ports.realtime.usersChanged(result.user.id)
        const user = await area().usersAdmin.browserJson(result.user)
        // Legacy quirk: the event goes to the acting admin, not to the edited user.
        if (result.hasUpdates) deps.ports.realtime.clientEmitter(actor.id, 'user_updated', user)
        return json(c, { success: true, user })
      })
      .delete('/users/:id', async (c) => {
        const target = await userTarget(c)
        if (target instanceof Response) return target
        const actor = c.get('user')!
        if (actor.id === c.req.param('id')) {
          logger.error(`[UserController] User ${actor.username} is attempting to delete self`)
          return sendStatus(c, 400)
        }
        if (target!.type === 'root') {
          logger.error(`[UserController] Admin user "${actor.username}" attempted to delete root user`)
          return sendStatus(c, 403)
        }
        const user = await area().usersAdmin.browserJson(target!)
        area().usersAdmin.delete(target!)
        deps.ports.realtime.usersChanged(target!.id)
        deps.ports.realtime.adminEmitter('user_removed', user)
        return json(c, { success: true })
      })
      .patch('/users/:id/openid-unlink', async (c) => {
        const target = await userTarget(c)
        if (target instanceof Response) return target
        if (area().usersAdmin.unlinkFromOpenID(target!)) {
          deps.ports.realtime.clientEmitter(c.get('user')!.id, 'user_updated', await area().usersAdmin.browserJson(target!))
        }
        return sendStatus(c, 200)
      })
      .get('/users/:id/listening-sessions', async (c) => {
        const target = await userTarget(c)
        if (target instanceof Response) return target
        const listeningSessions = await area().listening.getUserListeningSessions(c.req.param('id'))
        // Legacy spreads the session object (not its toJSON) and adds the user, like the sessions endpoint.
        return json(c, sessionsPage(listeningSessions, qsQuery(c), (session) => ({ ...session, user: { id: target!.id, username: target!.username } })))
      })
      .get('/users/:id/listening-stats', async (c) => {
        const target = await userTarget(c)
        if (target instanceof Response) return target
        return json(c, await area().listening.getUserListeningStats(c.req.param('id')))
      })
      .get('/me', async (c) => {
        const user = c.get('user')!
        return json(c, userToOldJSONForBrowser(user, await loadUserMediaProgress(deps, user.id)))
      })
      .get('/me/sessions', async (c) => {
        const user = c.get('user')!
        const query = qsQuery(c)
        const page = Math.max(0, toNumber(query.page, 0)!)
        const itemsPerPage = Math.max(1, toNumber(query.itemsPerPage, 10)!)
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
        const mediaProgress = (await loadUserMediaProgress(deps, user.id)).map(mediaProgressToOldJSON)
        // Optional filter, not in legacy (upstream #5276); a repeated, nested or empty one is ignored.
        const { libraryItemId } = qsQuery(c)
        return json(c, { mediaProgress: typeof libraryItemId === 'string' && libraryItemId ? mediaProgress.filter((mp) => mp.libraryItemId === libraryItemId) : mediaProgress })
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
          const result = await createUpdateMediaProgress(deps.db, user, itemProgress ?? {})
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
        const result = await createUpdateMediaProgress(deps.db, user, payload)
        if ('error' in result) return sendText(c, result.error, result.statusCode as ContentfulStatusCode)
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
          return sendText(c, 'Invalid year', 400)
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
      .get('/api-keys', async (c) => apiKeyAccess(c) ?? json(c, { apiKeys: await area().apiKeys.list() }))
      .post('/api-keys', async (c) => {
        const denied = apiKeyAccess(c)
        if (denied) return denied
        const result = await area().apiKeys.create(c.get('body'), c.get('user')!)
        return 'status' in result ? sendStatus(c, result.status) : json(c, result)
      })
      .patch('/api-keys/:id', async (c) => {
        const denied = apiKeyAccess(c)
        if (denied) return denied
        const result = await area().apiKeys.update(c.req.param('id'), c.get('body'), c.get('user')!)
        return 'status' in result ? sendStatus(c, result.status) : json(c, result)
      })
      .delete('/api-keys/:id', async (c) => apiKeyAccess(c) ?? sendStatus(c, area().apiKeys.delete(c.req.param('id')) ? 200 : 404))
      .post('/authorize', async (c) => json(c, await userLoginResponse(c.get('user')!, deps)))
      .get('/auth-settings', (c) => {
        const user = c.get('user')!
        if (!isAdminOrUp(user)) {
          logger.error(`[MiscController] Non-admin user "${user.username}" attempted to get auth settings`)
          return sendStatus(c, 403)
        }
        return json(c, area().authSettings.get())
      })
      .patch('/auth-settings', async (c) => {
        const user = c.get('user')!
        if (!isAdminOrUp(user)) {
          logger.error(`[MiscController] Non-admin user "${user.username}" attempted to update auth settings`)
          return sendStatus(c, 403)
        }
        const result = await area().authSettings.update(c.get('body'))
        return 'error' in result ? sendText(c, result.error, 400) : json(c, result)
      })
  )
}
