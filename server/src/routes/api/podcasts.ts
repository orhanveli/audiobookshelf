import { and, eq } from 'drizzle-orm'
import { Hono, type Context } from 'hono'
import type { AppEnv } from '../../app'
import { podcasts, libraryItems } from '../../db/schema'
import type { AppDeps } from '../../deps'
import { json } from '../../http/json'
import { requireLibraryAccess } from '../../http/permissions'
import { sendStatus } from '../../http/send-status'
import { logger } from '../../lib/logger'
import { generateOpml, parseOpml } from '../../lib/opml'
import { getPodcastFeed } from '../../lib/podcast-feed'
import { libraryItemToOldJSONExpanded } from '../../serializers/library-item'
import { isPodcastMedia } from '../../services/library-items'
import { userPermissionPodcastWhere } from '../../services/permission-filters'
import { validateUrl, type PodcastCoverDownloader } from '../../services/podcasts/create'

type Json = Record<string, any>
const isAdminOrUp = (type: string | null | undefined) => type === 'admin' || type === 'root'
const text = (c: Context<AppEnv>, status: 400 | 404 | 500, message: string) => c.body(message, status, { 'content-type': 'text/html; charset=utf-8' })

/** A6 podcasts: legacy `PodcastController` (`ApiRouter.js:249-265`) and `LibraryController.getOPMLFile` (`ApiRouter.js:94`). */
export function podcastRoutes(deps: AppDeps): Hono<AppEnv> {
  return (
    new Hono<AppEnv>()
      .post('/podcasts', async (c) => {
        const user = c.get('user')!
        if (!isAdminOrUp(user.type)) {
          logger.error(`[PodcastController] Non-admin user "${user.username}" attempted to create podcast`)
          return sendStatus(c, 403)
        }
        // A2's cover download, read at request time (P2-R23)
        const covers = deps.areas.items as unknown as PodcastCoverDownloader
        const result = await deps.areas.podcasts.create.create(c.get('body') as Json, covers)
        if (!result.ok) return text(c, result.status as 400 | 404 | 500, result.message!)
        const response = json(c, libraryItemToOldJSONExpanded(result.value))
        // Turn on podcast auto download cron if not already on (legacy does it after answering)
        const media = result.value.media
        if (isPodcastMedia(media) && media.autoDownloadEpisodes) deps.ports.cron.checkUpdatePodcastCron(result.value)
        return response
      })
      .post('/podcasts/feed', async (c) => {
        const user = c.get('user')!
        if (!isAdminOrUp(user.type)) {
          logger.error(`[PodcastController] Non-admin user "${user.username}" attempted to get podcast feed`)
          return sendStatus(c, 403)
        }
        const url = validateUrl(c.get('body').rssFeed)
        if (!url) return text(c, 400, 'Invalid request body. "rssFeed" must be a valid URL')
        const podcast = await getPodcastFeed(url, deps.config)
        if (!podcast) return text(c, 404, 'Podcast RSS feed request failed or invalid response data')
        return json(c, { podcast })
      })
      .post('/podcasts/opml/parse', (c) => {
        const user = c.get('user')!
        if (!isAdminOrUp(user.type)) {
          logger.error(`[PodcastController] Non-admin user "${user.username}" attempted to get feeds from opml`)
          return sendStatus(c, 403)
        }
        const opmlText = c.get('body').opmlText
        if (!opmlText) return sendStatus(c, 400)
        // A non-string is handed to htmlparser2 as legacy does: a number gives no feeds, an array throws (the 500 page; legacy's process exits, porting/podcasts.md)
        return json(c, { feeds: parseOpml(opmlText as string) })
      })
      .post('/podcasts/opml/create', async (c) => {
        const user = c.get('user')!
        if (!isAdminOrUp(user.type)) {
          logger.error(`[PodcastController] Non-admin user "${user.username}" attempted to bulk create podcasts`)
          return sendStatus(c, 403)
        }
        const body = c.get('body') as Json
        const rssFeeds = body.feeds
        if (!Array.isArray(rssFeeds) || !rssFeeds.length || rssFeeds.some((feed) => !validateUrl(feed))) {
          return text(c, 400, 'Invalid request body. "feeds" must be an array of RSS feed URLs')
        }
        const { libraryId, folderId } = body
        if (!libraryId || !folderId) return text(c, 400, 'Invalid request body. "libraryId" and "folderId" are required')
        const folder = await deps.areas.podcasts.create.findFolder(folderId, libraryId)
        if (!folder) return text(c, 404, 'Folder not found')
        deps.ports.podcastDownloads.createPodcastsFromFeedUrls(rssFeeds, folder, !!body.autoDownloadEpisodes)
        return sendStatus(c, 200)
      })
      // Legacy `LibraryController.getOPMLFile`: the library's podcasts the user may see (explicit and tag rules), as OPML
      .get('/libraries/:id/opml', requireLibraryAccess, async (c) => {
        const library = c.get('library')!
        const rows = await deps.db
          .select({ title: podcasts.title, feedURL: podcasts.feedURL, description: podcasts.description, itunesPageURL: podcasts.itunesPageURL, language: podcasts.language })
          .from(podcasts)
          .innerJoin(libraryItems, and(eq(podcasts.id, libraryItems.mediaId), eq(libraryItems.libraryId, library.id)))
          .where(userPermissionPodcastWhere(c.get('user')!))
        return c.body(generateOpml(rows), 200, { 'content-type': 'application/xml; charset=utf-8' })
      })
  )
}
