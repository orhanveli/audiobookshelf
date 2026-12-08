import { extname } from 'node:path'
import { Hono } from 'hono'
import type { AppEnv } from '../app'
import type { AppDeps } from '../deps'
import { sendFile, xAccelResponse } from '../http/send-file'
import { sendStatus } from '../http/send-status'
import { logger } from '../lib/logger'
import { getAudioMimeTypeFromExtname } from '../lib/mime'
import { toNumber } from '../services/playback/session-admin'
import { PlayMethod } from '../services/playback/sessions'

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
      // Legacy reads `user.username` unguarded and the request hangs; answer 404 instead (P2-R22, deviations row).
      logger.error(`[SessionController] Unable to find user "${playbackSession.userId}" for playback session "${id}"`)
      return sendStatus(c, 404)
    }
    logger.debug(`[SessionController] Serving audio track ${audioTrack.index} for session "${id}" belonging to user "${user.username}"`)

    // Express does not set the correct mimetype for m4b files so use our defined mimetypes if available
    return xAccelResponse(c, filePath) ?? (await sendFile(c, filePath, { contentType: getAudioMimeTypeFromExtname(extname(filePath)) ?? undefined }))
  })

  return router
}
