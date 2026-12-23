import { basename, extname, isAbsolute, join, relative } from 'node:path'
import { Hono } from 'hono'
import type { AppEnv } from '../app'
import type { AppDeps } from '../deps'
import { sendFile } from '../http/send-file'
import { sendStatus } from '../http/send-status'
import { pathExists } from '../lib/legacy-utils'
import { logger } from '../lib/logger'

// Legacy `routers/HlsRouter.js`. No auth: the open stream id is the credential, as in legacy.

/** Legacy `parseSegmentFilename`: the number after the first `-` of the basename (`output-12.ts` → 12). */
const parseSegmentFilename = (filename: string): number => Number(basename(filename, extname(filename)).split('-')[1])

/** Legacy `validateStreamFilePath`: the file must be inside the stream dir (prevents arbitrary file reads). */
const validateStreamFilePath = (streamDir: string, filepath: string): boolean => {
  const rel = relative(streamDir, filepath)
  return !!rel && !rel.startsWith('..') && !isAbsolute(rel)
}

/** The files a stream makes for its player. Its folder also holds `files.txt` and ffmpeg's own `final-output.m3u8`. */
const STREAM_FILE = /^output(-\d+\.ts|\.m3u8)$/

/** A4 `/hls/:stream/:file`, mounted at `<base>/hls`. Pre-mounted in `app.ts` (S4); the area adds its routes here. */
export function hlsRoutes(deps: AppDeps): Hono<AppEnv> {
  const router = new Hono<AppEnv>()
  const streamsPath = join(deps.config.metadataPath, 'streams')

  // Legacy `streamFileRequest`: file must have extname .ts or .m3u8.
  router.get('/:stream/:file', async (c) => {
    const { stream: streamId, file } = c.req.param()
    // Ensure stream is open (legacy `PlaybackSessionManager.getStream`)
    const session = deps.areas.playback.playbackSessions.getSession(streamId)
    const stream = session?.stream
    if (!stream) {
      logger.error(`[HlsRouter] Stream "${streamId}" does not exist`)
      return sendStatus(c, 404)
    }

    // Ensure stream filepath is valid
    const streamDir = join(streamsPath, streamId)
    const fullFilePath = join(streamDir, file)
    if (!validateStreamFilePath(streamDir, fullFilePath)) {
      logger.error(`[HlsRouter] Invalid file parameter "${file}"`)
      return sendStatus(c, 400)
    }

    const fileExt = extname(file)
    if (fileExt !== '.ts' && fileExt !== '.m3u8') {
      logger.error(`[HlsRouter] Invalid file parameter "${file}" extname. Must be .ts or .m3u8`)
      return sendStatus(c, 400)
    }

    if (!STREAM_FILE.test(file)) return sendStatus(c, 404)

    if (!(await pathExists(fullFilePath))) {
      logger.warn('File path does not exist', fullFilePath)
      if (fileExt === '.ts') {
        const segNum = parseSegmentFilename(file)
        if (stream.isResetting) {
          logger.info(`[HlsRouter] Stream ${streamId} is currently resetting`)
        } else {
          const startTimeForReset = await stream.checkSegmentNumberRequest(segNum)
          if (startTimeForReset) {
            // HLS.js will restart the stream at the new time
            logger.info(`[HlsRouter] Resetting Stream - notify client @${startTimeForReset}s`)
            if (session.userId) deps.ports.realtime.clientEmitter(session.userId, 'stream_reset', { startTime: startTimeForReset, streamId: stream.id })
          }
        }
      }
      return sendStatus(c, 404)
    }

    const res = await sendFile(c, fullFilePath)
    // Bun adds a `Content-Disposition` to an `application/*` file body, which legacy does not send; a playlist is small enough to send from memory.
    return fileExt === '.m3u8' && res.body ? new Response(await res.arrayBuffer(), res) : res
  })

  return router
}
