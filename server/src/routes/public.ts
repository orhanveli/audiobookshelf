import { extname } from 'node:path'
import { Hono, type Context } from 'hono'
import type { AppEnv } from '../app'
import type { AppDeps } from '../deps'
import { clientOf } from './auth'
import { clearCookie, readCookie } from '../http/cookies'
import { json } from '../http/json'
import { qsQuery } from '../http/query'
import { sendFile, xAccelResponse } from '../http/send-file'
import { sendNoContent, sendStatus } from '../http/send-status'
import { zipResponse } from '../http/zip'
import type { PortResult } from '../ports'
import { toNumber } from '../lib/legacy-utils'
import { logger } from '../lib/logger'
import { getAudioMimeTypeFromExtname } from '../lib/mime'
import { PlayMethod } from '../services/playback/sessions'
import { findShareSession, openMediaItemShare, shareDownloadItem, updateShareProgress } from '../services/playback/shares'

const SHARE_COOKIE = 'share_session_id'
const html = (c: Context<AppEnv>, text: string, status: 400 | 403 | 404 | 500) => c.body(text, status, { 'content-type': 'text/html; charset=utf-8' })
/** A failed `PortResult`: legacy's `res.status(n).send(message)`, or `res.sendStatus(n)` without a message. */
const failure = (c: Context<AppEnv>, r: { status: number; message?: string }) => (r.message === undefined ? sendStatus(c, r.status as 404) : html(c, r.message, r.status as 404))
/** Express `res.cookie(name, value, { maxAge, httpOnly: true })` (`cookie` package attribute order, default path `/`). */
function setShareCookie(c: Context<AppEnv>, value: string, maxAgeMs: number): void {
  const expires = new Date(Date.now() + maxAgeMs).toUTCString()
  c.header('set-cookie', `${SHARE_COOKIE}=${encodeURIComponent(value)}; Max-Age=${Math.floor(maxAgeMs / 1000)}; Path=/; Expires=${expires}; HttpOnly`, { append: true })
}

/** A4 `/public/...` (shares), mounted at `<base>/public`. Pre-mounted in `app.ts` (S4); the area adds its routes here. */
export function publicRoutes(deps: AppDeps): Hono<AppEnv> {
  const router = new Hono<AppEnv>()

  // Legacy `SessionController.getTrack`: no auth, the open session id is the credential.
  router.get('/session/:id/track/:index', async (c) => {
    const { id, index } = c.req.param()
    const audioTrackIndex = toNumber(index, null)
    if (audioTrackIndex === null) {
      logger.error(`[SessionController] Invalid audio track index "${index}"`)
      return sendStatus(c, 400)
    }

    const playbackSession = deps.areas.playback.playbackSessions.getSession(id)
    if (!playbackSession) {
      logger.error(`[SessionController] Unable to find playback session with id=${id}`)
      return sendStatus(c, 404)
    }

    let audioTrack = playbackSession.audioTracks.find((t) => toNumber(t.index, 1) === audioTrackIndex)
    // Support clients passing 0 or 1 for podcast episode audio track index (handles old episodes pre-v2.21.0 having null index)
    if (!audioTrack && playbackSession.mediaType === 'podcast' && audioTrackIndex === 0) audioTrack = playbackSession.audioTracks[0]
    if (!audioTrack) {
      logger.error(`[SessionController] Unable to find audio track with index=${audioTrackIndex}`)
      return sendStatus(c, 404)
    }

    // Redirect transcode requests to the HLS router
    // Handles bug introduced in android v0.10.0-beta where transcode requests are made to this endpoint
    if (playbackSession.playMethod === PlayMethod.TRANSCODE && audioTrack.contentUrl) {
      logger.debug(`[SessionController] Redirecting transcode request to "${audioTrack.contentUrl}"`)
      // shortcut: no Express "Found. Redirecting to" body; pinned by the pending/plan3 case once transcodes exist (deviations row).
      return c.redirect(audioTrack.contentUrl as string, 302)
    }

    const filePath = (audioTrack.metadata as { path?: string } | null)?.path
    if (!filePath) {
      logger.error(`[SessionController] Invalid audio track "${audioTrack.index}" for session "${id}"`)
      return sendStatus(c, 500)
    }

    const user = await deps.users.getById(playbackSession.userId)
    if (!user) {
      // Legacy reads `user.username` unguarded and the unhandled rejection exits the process; answer 404 instead (P2-R22, P2-R26, deviations row).
      logger.error(`[SessionController] Unable to find user "${playbackSession.userId}" for playback session "${id}"`)
      return sendStatus(c, 404)
    }
    logger.debug(`[SessionController] Serving audio track ${audioTrack.index} for session "${id}" belonging to user "${user.username}"`)

    // Express does not set the correct mimetype for m4b files so use our defined mimetypes if available
    return xAccelResponse(c, filePath) ?? (await sendFile(c, filePath, { contentType: getAudioMimeTypeFromExtname(extname(filePath)) ?? undefined }))
  })

  // Legacy `ShareController` public routes: no auth, the `share_session_id` cookie is the credential for the sub-routes.
  const shareDeps = { db: deps.db, shares: deps.shares, libraryItems: deps.libraryItems, routerBasePath: deps.config.routerBasePath }
  const shareCookie = (c: Context<AppEnv>) => readCookie(c, SHARE_COOKIE) || null

  router.get('/share/:slug', async (c) => {
    const { result, clearCookie: clear, setCookie } = await openMediaItemShare(shareDeps, c.req.param('slug'), qsQuery(c).t, readCookie(c, SHARE_COOKIE), clientOf(c))
    if (clear) clearCookie(c, SHARE_COOKIE)
    if (!result.ok) return failure(c, result)
    // 30 day cookie
    if (setCookie) setShareCookie(c, setCookie.value, setCookie.maxAgeMs)
    return json(c, result.value)
  })

  router.get('/share/:slug/track/:index', async (c) => {
    const sessionId = shareCookie(c)
    if (!sessionId) return html(c, 'Share session not set', 404)
    const found = await findShareSession(shareDeps, c.req.param('slug'), sessionId)
    if (!found.ok) return failure(c, found)
    const index = Number.parseInt(c.req.param('index'))
    const audioTrack = found.value.session.audioTracks.find((t) => t.index === index)
    if (!audioTrack) return html(c, 'Track not found', 404)
    const audioTrackPath = (audioTrack.metadata as { path: string }).path
    // Express does not set the correct mimetype for m4b files so use our defined mimetypes if available
    return xAccelResponse(c, audioTrackPath) ?? (await sendFile(c, audioTrackPath, { contentType: getAudioMimeTypeFromExtname(extname(audioTrackPath)) ?? undefined }))
  })

  router.get('/share/:slug/cover', async (c) => {
    const sessionId = shareCookie(c)
    if (!sessionId) return html(c, 'Share session not set', 404)
    const found = await findShareSession(shareDeps, c.req.param('slug'), sessionId)
    if (!found.ok) return failure(c, found)
    const coverPath = found.value.session.coverPath
    if (!coverPath) return html(c, 'Cover image not found', 404)
    return xAccelResponse(c, coverPath) ?? (await sendFile(c, coverPath))
  })

  router.get('/share/:slug/download', async (c) => {
    const sessionId = shareCookie(c)
    if (!sessionId) return html(c, 'Share session not set', 404)
    const found = await findShareSession(shareDeps, c.req.param('slug'), sessionId, { download: true })
    if (!found.ok) return failure(c, found)
    const { session } = found.value
    const libraryItem = await shareDownloadItem(deps.db, session.libraryItemId)
    if (!libraryItem) return html(c, 'Library item not found', 404)

    const itemPath = libraryItem.path as string
    const itemTitle = session.displayTitle
    logger.info(`[ShareController] Requested download for book "${itemTitle}" at "${itemPath}"`)
    const failed = (error: unknown): Response => {
      logger.error(`[ShareController] Download failed for item "${itemTitle}" at "${itemPath}"`, error)
      return html(c, 'Failed to download the item', 500)
    }
    try {
      if (libraryItem.isFile) {
        // `relPath ?? ''`: Express `res.download(path, null)` still names the attachment after the path.
        const res = await sendFile(c, itemPath, { download: libraryItem.relPath ?? '', contentType: getAudioMimeTypeFromExtname(extname(itemPath)) ?? undefined, onError: failed })
        if (res.status < 400) logger.info(`[ShareController] Downloaded item "${itemTitle}" at "${itemPath}"`)
        return res
      }
      // shortcut: the zip streams after the response starts, so "Downloaded item" is logged up front and a mid-stream error cannot become the 500 text; legacy behaves the same once headers are sent.
      const res = zipResponse(c, `${itemTitle}.zip`, [{ dir: itemPath, name: '' }])
      logger.info(`[ShareController] Downloaded item "${itemTitle}" at "${itemPath}"`)
      return res
    } catch (error) {
      return failed(error)
    }
  })

  router.patch('/share/:slug/progress', async (c) => {
    const sessionId = shareCookie(c)
    if (!sessionId) return html(c, 'Share session not set', 404)
    const result: PortResult = await updateShareProgress(shareDeps, c.req.param('slug'), sessionId, c.get('body')?.currentTime)
    if (!result.ok) return failure(c, result)
    return sendNoContent(c)
  })

  return router
}
