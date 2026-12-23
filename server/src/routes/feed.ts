import { closeSync, openSync, readSync } from 'node:fs'
import path from 'node:path'
import { Hono, type Context } from 'hono'
import type { AppEnv } from '../app'
import type { AppDeps } from '../deps'
import { originalHostPrefix } from '../http/host-prefix'
import { errorPage } from '../http/not-found'
import { pipeFile, sendFile } from '../http/send-file'
import { sendStatus } from '../http/send-status'
import { logger } from '../lib/logger'
import { getAudioMimeTypeFromExtname } from '../lib/mime'
import { buildFeedXml } from '../serializers/feed-xml'

/**
 * The error legacy's `fs.createReadStream` emits before its first byte (open, then the first read: ENOENT, EACCES, EISDIR), or null
 * when the file can be streamed.
 */
function readError(filePath: string): Error | null {
  try {
    const fd = openSync(filePath, 'r')
    try {
      readSync(fd, Buffer.alloc(1), 0, 1, 0)
    } finally {
      closeSync(fd)
    }
    return null
  } catch (error) {
    return error as Error
  }
}

/**
 * The URL's path segments after `<base>/feed/`, decoded as Express decodes route params: a malformed escape is the finalhandler
 * 400 page (`Failed to decode param`). Hono would hand the raw text on instead.
 */
function feedSegments(c: Context<AppEnv>): string[] | null {
  const { routerBasePath } = c.get('deps').config
  let pathname = new URL(c.req.url).pathname
  if (pathname.startsWith(routerBasePath)) pathname = pathname.slice(routerBasePath.length)
  try {
    return pathname.split('/').slice(2).map(decodeURIComponent)
  } catch {
    return null
  }
}

/**
 * A5 `/feed/...` (RSS feeds), mounted at `<base>`: its routes carry the `/feed` prefix. Pre-mounted in `app.ts` (S4).
 * Legacy `Server.js:351-361` and `RssFeedManager.getFeed` / `getFeedCover` / `getFeedItem`; public, no auth.
 * Attach middleware per route only, never `router.use` (it would run for every later route and every unknown path).
 */
export function feedRoutes(deps: AppDeps): Hono<AppEnv> {
  const feeds = deps.areas.collectionsFeeds.feeds
  return (
    new Hono<AppEnv>()
      .get('/feed/:slug', async (c) => {
        const slug = feedSegments(c)?.[0]
        if (slug === undefined) return errorPage(c, 400, 'Bad Request')
        logger.info(`[Server] Requesting rss feed ${slug}`)
        if (slug.includes('\0')) return sendStatus(c, 400)

        let feed = await deps.feeds.findFeedBySlug(slug)
        if (!feed) {
          logger.warn(`[RssFeedManager] Feed not found ${slug}`)
          return sendStatus(c, 404)
        }
        // Legacy throws here for an entity that is gone, and when the rebuild fails (`null.buildXml`): the process exits.
        // The 500 page instead (porting/collections-feeds.md).
        try {
          if (await feeds.checkFeedRequiresUpdate(feed)) {
            logger.info(`[RssFeedManager] Feed "${feed.title}" requires update - updating feed`)
            feed = await feeds.updateFeedForEntity(feed)
            if (!feed) throw new Error('Feed update failed')
          }
        } catch (error) {
          logger.error(`[RssFeedManager] Failed to update feed ${slug}`, error)
          return errorPage(c, 500, 'Internal Server Error')
        }
        return c.body(buildFeedXml(feed, originalHostPrefix(c), new Date()), 200, { 'content-type': 'text/xml; charset=utf-8' })
      })
      // Express `/feed/:slug/cover*`: anything after `cover` (`/cover.jpg?ts=...` is what the feed links).
      .get('/feed/:slug/:cover{cover.*}', async (c) => {
        const slug = feedSegments(c)?.[0]
        if (slug === undefined) return errorPage(c, 400, 'Bad Request')
        if (slug.includes('\0')) return sendStatus(c, 400)
        const feed = await deps.feeds.findFeedBySlug(slug)
        if (!feed) {
          logger.debug(`[RssFeedManager] Feed not found ${slug}`)
          return sendStatus(c, 404)
        }
        // The cover of a book the feed's owner may not open is a missing cover, as its episodes are missing (P2-R42).
        if (!feed.coverPath || (await feeds.fileHidden(feed, feed.coverPath))) return sendStatus(c, 404)
        // Legacy streams the file and answers 404 when the stream errors before the headers are sent.
        const error = readError(feed.coverPath)
        if (error) {
          logger.error(`[RssFeedManager] Error streaming cover image: ${error.message}`)
          return sendStatus(c, 404)
        }
        return pipeFile(c, feed.coverPath, `image/${path.extname(feed.coverPath).toLowerCase().slice(1)}`)
      })
      // Express `/feed/:slug/item/:episodeId/*`: a `/` after the episode id is required (the enclosure URL ends in `/media.<ext>`).
      .get('/feed/:slug/item/:episodeId/*', async (c) => {
        const segments = feedSegments(c)
        if (!segments) return errorPage(c, 400, 'Bad Request')
        const [slug, , episodeId] = segments as [string, string, string]
        if (segments.length < 4) return c.notFound()
        logger.debug(`[Server] Requesting rss feed episode ${slug}/${episodeId}`)
        if (slug.includes('\0')) return sendStatus(c, 400)
        const feed = await deps.feeds.findFeedBySlug(slug)
        if (!feed) {
          logger.debug(`[RssFeedManager] Feed not found ${slug}`)
          return sendStatus(c, 404)
        }
        const episodePath = feed.feedEpisodes.find((ep) => ep.id === episodeId)?.filePath
        // P2-R42: a book the feed's owner may not open answers as a missing episode (legacy serves it until the feed is rebuilt).
        if (!episodePath || (await feeds.fileHidden(feed, episodePath))) {
          logger.error(`[RssFeedManager] Feed episode not found ${episodeId}`)
          return sendStatus(c, 404)
        }
        // Express does not set the correct mimetype for m4b files so use our defined mimetypes if available
        const audioMimeType = getAudioMimeTypeFromExtname(path.extname(episodePath))
        return sendFile(c, episodePath, audioMimeType ? { headers: { 'content-type': audioMimeType } } : {})
      })
  )
}
