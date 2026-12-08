import { Hono, type Context, type MiddlewareHandler } from 'hono'
import type { AppEnv } from '../../app'
import { getClientIp } from '../../auth/client-ip'
import type { AppDeps } from '../../deps'
import { json } from '../../http/json'
import { requireLibraryItem } from '../../http/library-item'
import { sendStatus } from '../../http/send-status'
import { logger } from '../../lib/logger'
import { playbackSessionToJSONForClient, type OpenPlaybackSession } from '../../serializers/playback-session'
import { isPodcastMedia } from '../../services/library-items'
import { itemHasAudioTracks } from '../../services/playback/sessions'
import type { ClientInfo } from '../../services/tokens'

declare module 'hono' {
  interface ContextVariableMap {
    /** Set by `openSessionMiddleware`: an open session the user may use. */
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

  return router
}
