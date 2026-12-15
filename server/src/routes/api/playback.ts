import { Hono, type Context, type MiddlewareHandler } from 'hono'
import type { AppEnv } from '../../app'
import { getClientIp } from '../../auth/client-ip'
import { canDelete, canUpdate } from '../../auth/item-access'
import type { AppDeps } from '../../deps'
import { json } from '../../http/json'
import { qsQuery } from '../../http/query'
import { requireLibraryItem } from '../../http/library-item'
import { sendNoContent, sendStatus } from '../../http/send-status'
import { isUUID } from '../../lib/legacy-utils'
import { logger } from '../../lib/logger'
import { playbackSessionToJSON, playbackSessionToJSONForClient, type OpenPlaybackSession } from '../../serializers/playback-session'
import { isPodcastMedia } from '../../services/library-items'
import { getStoredSession, listSessions, minifiedUsers, removeStoredSession, removeStoredSessions } from '../../services/playback/session-admin'
import { itemHasAudioTracks } from '../../services/playback/sessions'
import { createMediaItemShare, deleteMediaItemShare } from '../../services/playback/shares'
import type { ClientInfo } from '../../services/tokens'

declare module 'hono' {
  interface ContextVariableMap {
    /** Set by `openSessionMiddleware` (an open session) or `storedSessionMiddleware` (a stored one) for a session the user may use. */
    playbackSession?: OpenPlaybackSession
  }
}

/** Legacy `requestIp.getClientIp(req)` and the user agent, as `getDeviceInfo` reads them. */
const clientOf = (c: Context<AppEnv>): ClientInfo => ({
  ip: getClientIp(c.req.raw.headers, c.env?.server?.requestIP(c.req.raw)?.address),
  userAgent: c.req.header('user-agent')
})

const isAdminOrUp = (type: string | null) => type === 'root' || type === 'admin'

/** Legacy `SessionController.openSessionMiddleware`: the open session (404), owned by the user unless admin (403). */
const openSessionMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = c.get('user')!
  const playbackSession = c.get('deps').areas.playback.playbackSessions.getSession(c.req.param('id')!)
  if (!playbackSession) return sendStatus(c, 404)
  if (playbackSession.userId !== user.id && !isAdminOrUp(user.type)) {
    logger.error(`[SessionController] Non-admin user "${user.username}" attempting to access session belonging to another user "${c.req.param('id')}"`)
    return sendStatus(c, 403)
  }
  c.set('playbackSession', playbackSession)
  await next()
}

/** Legacy `SessionController.middleware`: the stored session (404), owned by the user unless admin (403), then the method's permission (403). */
const storedSessionMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = c.get('user')!
  const id = c.req.param('id')!
  const playbackSession = await getStoredSession(c.get('deps').db, id)
  if (!playbackSession) {
    logger.error(`[SessionController] Unable to find playback session with id=${id}`)
    return sendStatus(c, 404)
  }
  if (playbackSession.userId !== user.id && !isAdminOrUp(user.type)) {
    logger.error(`[SessionController] Non-admin user "${user.username}" attempted to access session belonging to another user "${id}"`)
    return sendStatus(c, 403)
  }
  if (c.req.method === 'DELETE' && !canDelete(user)) {
    logger.warn(`[SessionController] User "${user.username}" attempted to delete without permission`)
    return sendStatus(c, 403)
  } else if ((c.req.method === 'PATCH' || c.req.method === 'POST') && !canUpdate(user)) {
    logger.warn(`[SessionController] User "${user.username}" attempted to update without permission`)
    return sendStatus(c, 403)
  }
  c.set('playbackSession', playbackSession)
  await next()
}

/** A4 playback: `/users/online`, `/items/:id/play*`, `/sessions`, `/session`, `/share`. Pre-mounted in `routes/api/index.ts` (S4); the area adds its routes here. */
export function playbackRoutes(deps: AppDeps): Hono<AppEnv> {
  const router = new Hono<AppEnv>()
  const sessions = () => deps.areas.playback.playbackSessions

  // Legacy `LibraryItemController.startPlaybackSession`.
  router.post('/items/:id/play', requireLibraryItem, async (c) => {
    const item = c.get('libraryItem')!
    if (!itemHasAudioTracks(item)) {
      logger.error(`[LibraryItemController] startPlaybackSession cannot playback ${item.id}`)
      return sendStatus(c, 404)
    }
    return json(c, await sessions().startSessionRequest(c.get('user')!, item, null, c.get('body') ?? {}, clientOf(c)))
  })

  // Legacy `LibraryItemController.startEpisodePlaybackSession`.
  router.post('/items/:id/play/:episodeId', requireLibraryItem, async (c) => {
    const item = c.get('libraryItem')!
    if (!isPodcastMedia(item.media)) {
      logger.error(`[LibraryItemController] startEpisodePlaybackSession invalid media type ${item.id}`)
      return sendStatus(c, 400)
    }
    const episodeId = c.req.param('episodeId')
    if (!item.media.podcastEpisodes.some((ep) => ep.id === episodeId)) {
      logger.error(`[LibraryItemController] startPlaybackSession episode ${episodeId} not found for item ${item.id}`)
      return sendStatus(c, 404)
    }
    return json(c, await sessions().startSessionRequest(c.get('user')!, item, episodeId, c.get('body') ?? {}, clientOf(c)))
  })

  // Legacy `UserController.getOnlineUsers` (mounted before users-auth's `/users/:id`). `res.json` runs each session's `toJSON`.
  router.get('/users/online', (c) => {
    if (!isAdminOrUp(c.get('user')!.type)) return sendStatus(c, 403)
    return json(c, { usersOnline: deps.ports.realtime.getUsersOnline(), openSessions: sessions().sessions.map(playbackSessionToJSON) })
  })

  // Legacy `SessionController.getAllWithUserData`: 404 (not 403) for non-admins.
  router.get('/sessions', async (c) => {
    const user = c.get('user')!
    if (!isAdminOrUp(user.type)) {
      logger.error(`[SessionController] getAllWithUserData: Non-admin user "${user.username}" requested all session data`)
      return sendStatus(c, 404)
    }
    return json(c, await listSessions(deps.db, qsQuery(c)))
  })

  // Legacy `SessionController.delete`: closes the session if it is open, then removes the row.
  router.delete('/sessions/:id', storedSessionMiddleware, async (c) => {
    const session = c.get('playbackSession')!
    if (sessions().getSession(session.id)) await sessions().removeSession(session.id)
    await removeStoredSession(deps.db, session.id)
    return sendStatus(c, 200)
  })

  // Legacy `SessionController.getOpenSessions`.
  router.get('/sessions/open', async (c) => {
    const user = c.get('user')!
    if (!isAdminOrUp(user.type)) {
      logger.error(`[SessionController] getOpenSessions: Non-admin user "${user.username}" requested open session data`)
      return sendStatus(c, 404)
    }
    const minifiedUserObjects = await minifiedUsers(deps.db)
    return json(c, {
      sessions: sessions().sessions.map((se) => ({ ...playbackSessionToJSON(se), user: minifiedUserObjects.find((u) => u.id === se.userId) || null })),
      shareSessions: deps.shares.openSharePlaybackSessions.map(playbackSessionToJSON)
    })
  })

  // Legacy `SessionController.batchDelete`.
  router.post('/sessions/batch/delete', async (c) => {
    const user = c.get('user')!
    if (!isAdminOrUp(user.type)) {
      logger.error(`[SessionController] Non-admin user "${user.username}" attempted to batch delete sessions`)
      return sendStatus(c, 403)
    }
    const body = c.get('body') ?? {}
    const ids = body.sessions as unknown[] | undefined
    if (!ids?.length || !Array.isArray(ids) || ids.some((s) => !isUUID(s))) {
      logger.error(`[SessionController] Invalid request body. "sessions" array is required`, body)
      return c.body('Invalid request body. "sessions" array of session id strings is required.', 400, { 'content-type': 'text/html; charset=utf-8' })
    }
    // Check if any of these sessions are open and close it
    for (const sessionId of ids as string[]) {
      if (sessions().getSession(sessionId)) await sessions().removeSession(sessionId)
    }
    try {
      const sessionsRemoved = await removeStoredSessions(deps.db, ids as string[])
      logger.info(`[SessionController] ${sessionsRemoved} playback sessions removed by "${user.username}"`)
      return sendStatus(c, 200)
    } catch (error) {
      logger.error(`[SessionController] Failed to remove playback sessions`, error)
      return c.body('Failed to remove sessions', 500, { 'content-type': 'text/html; charset=utf-8' })
    }
  })

  // Legacy `SessionController.syncLocal` -> `syncLocalSessionRequest`.
  router.post('/session/local', async (c) => {
    const user = c.get('user')!
    const body = c.get('body') ?? {}
    const deviceInfo = await sessions().getDeviceInfo(clientOf(c), body.deviceInfo as Record<string, unknown> | undefined, user.id)
    const result = await sessions().syncLocalSession(user, body, deviceInfo)
    if (result.error) return c.body(result.error, 500, { 'content-type': 'text/html; charset=utf-8' })
    return sendStatus(c, 200)
  })

  // Legacy `SessionController.syncLocalSessions` -> `syncLocalSessionsRequest`.
  router.post('/session/local-all', async (c) => {
    const user = c.get('user')!
    const body = c.get('body') ?? {}
    const deviceInfo = await sessions().getDeviceInfo(clientOf(c), body.deviceInfo as Record<string, unknown> | undefined, user.id)
    return json(c, await sessions().syncLocalSessions(user, (body.sessions as Array<Record<string, unknown>>) || [], deviceInfo))
  })

  // Legacy `SessionController.getOpenSession`.
  router.get('/session/:id', openSessionMiddleware, async (c) => {
    const session = c.get('playbackSession')!
    const item = await deps.libraryItems.getExpandedById(session.libraryItemId!)
    return json(c, playbackSessionToJSONForClient(session, item ?? undefined))
  })

  // Legacy `SessionController.sync` -> `syncSessionRequest`.
  router.post('/session/:id/sync', openSessionMiddleware, async (c) => {
    const ok = await sessions().syncSession(c.get('user')!, c.get('playbackSession')!, c.get('body') ?? {})
    return sendStatus(c, ok ? 200 : 500)
  })

  // Legacy `SessionController.close` -> `closeSessionRequest`: an empty body closes without syncing.
  router.post('/session/:id/close', openSessionMiddleware, async (c) => {
    let syncData: Record<string, unknown> | null = c.get('body') ?? null
    if (syncData && !Object.keys(syncData).length) syncData = null
    await sessions().closeSession(c.get('user')!, c.get('playbackSession')!, syncData)
    return sendStatus(c, 200)
  })

  // Legacy `ShareController.createMediaItemShare` (ApiRouter.js:331).
  router.post('/share/mediaitem', async (c) => {
    const user = c.get('user')!
    if (!isAdminOrUp(user.type)) {
      logger.error(`[ShareController] Non-admin user "${user.username}" attempted to create item share`)
      return sendStatus(c, 403)
    }
    const result = await createMediaItemShare(c.get('deps'), user, c.get('body') ?? {})
    if (!result.ok && result.message === undefined) return sendStatus(c, result.status as 403)
    if (!result.ok) return c.body(result.message!, result.status as 400, { 'content-type': 'text/html; charset=utf-8' })
    return json(c, result.value, 201)
  })

  // Legacy `ShareController.deleteMediaItemShare`.
  router.delete('/share/mediaitem/:id', async (c) => {
    const user = c.get('user')!
    if (!isAdminOrUp(user.type)) {
      logger.error(`[ShareController] Non-admin user "${user.username}" attempted to delete item share`)
      return sendStatus(c, 403)
    }
    const result = await deleteMediaItemShare(c.get('deps'), c.req.param('id'))
    if (!result.ok) return c.body(result.message!, result.status as 404, { 'content-type': 'text/html; charset=utf-8' })
    return sendNoContent(c)
  })

  return router
}
