import { and, eq } from 'drizzle-orm'
import { Hono, type Context } from 'hono'
import type { AppEnv } from '../../app'
import { podcasts, libraryItems } from '../../db/schema'
import type { AppDeps } from '../../deps'
import { json } from '../../http/json'
import { requireLibraryAccess } from '../../http/permissions'
import { requirePodcastItem } from '../../http/podcast'
import { qsQuery } from '../../http/query'
import { zipResponse } from '../../http/zip'
import { sendStatus } from '../../http/send-status'
import { logger } from '../../lib/logger'
import { generateOpml, parseOpml } from '../../lib/opml'
import { findMatchingEpisodesInFeed, getPodcastFeed } from '../../lib/podcast-feed'
import { libraryItemToOldJSON, libraryItemToOldJSONExpanded } from '../../serializers/library-item'
import { podcastEpisodeToOldJSON, podcastEpisodeToOldJSONExpanded } from '../../serializers/podcast'
import { isPodcastMedia, type LibraryItemExpanded, type PodcastExpanded } from '../../services/library-items'
import { userPermissionPodcastWhere } from '../../services/permission-filters'
import { validateUrl, type PodcastCoverDownloader } from '../../services/podcasts/create'
import type { PodcastEpisodeMatcher } from '../../services/podcasts/check-new'
import { buildEpisodeZipFileEntries, type EpisodeBatchError } from '../../services/podcasts/episodes'
import { canDelete, canDownload, canUpdate } from '../../auth/item-access'

type Json = Record<string, any>
const isAdminOrUp = (type: string | null | undefined) => type === 'admin' || type === 'root'
const text = (c: Context<AppEnv>, status: 400 | 404 | 500, message: string) => c.body(message, status, { 'content-type': 'text/html; charset=utf-8' })
// Legacy `sendErrorResult`
const sendErrorResult = (c: Context<AppEnv>, result: EpisodeBatchError) => (result.errorMessage ? text(c, result.errorStatus as 400, result.errorMessage) : sendStatus(c, result.errorStatus))
// Set by `requirePodcastItem`, which refuses anything but a podcast
const podcastItem = (c: Context<AppEnv>) => c.get('libraryItem') as LibraryItemExpanded & { media: PodcastExpanded }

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
      .post('/podcasts/episodes/batch/get', async (c) => {
        try {
          const resolved = await deps.areas.podcasts.episodes.resolveMinimal(c.get('body')?.episodes, c.get('user')!)
          if ('errorStatus' in resolved) return sendErrorResult(c, resolved)
          return json(c, { episodes: resolved.resolvedEpisodes.map(({ libraryItem, episode }) => podcastEpisodeToOldJSONExpanded(episode, libraryItem.id)) })
        } catch (error) {
          logger.error(`[PodcastController] Failed to batch get episodes`, error)
          return text(c, 500, 'Failed to get episodes')
        }
      })
      .post('/podcasts/episodes/batch/update', async (c) => {
        const user = c.get('user')!
        if (!canUpdate(user)) {
          logger.warn(`[PodcastController] User "${user.username}" attempted to batch update episodes without permission`)
          return sendStatus(c, 403)
        }
        try {
          const resolved = await deps.areas.podcasts.episodes.resolve(c.get('body'), user, true)
          if ('errorStatus' in resolved) return sendErrorResult(c, resolved)
          if (!resolved.resolvedEpisodes.length) return text(c, 404, 'Episodes not found')
          return json(c, { success: true, updates: deps.areas.podcasts.episodes.batchUpdate(resolved.resolvedEpisodes) })
        } catch (error) {
          logger.error(`[PodcastController] Failed to batch update episodes`, error)
          return text(c, 500, 'Failed to update episodes')
        }
      })
      .post('/podcasts/episodes/batch/delete', async (c) => {
        const user = c.get('user')!
        if (!canDelete(user)) {
          logger.warn(`[PodcastController] User "${user.username}" attempted to batch delete episodes without permission`)
          return sendStatus(c, 403)
        }
        const hardDelete = qsQuery(c).hard === '1'
        try {
          const resolved = await deps.areas.podcasts.episodes.resolve(c.get('body')?.episodes, user)
          if ('errorStatus' in resolved) return sendErrorResult(c, resolved)
          if (!resolved.resolvedEpisodes.length) return text(c, 404, 'Episodes not found')
          return json(c, { success: true, removed: await deps.areas.podcasts.episodes.batchDelete(resolved.resolvedEpisodes, hardDelete) })
        } catch (error) {
          logger.error(`[PodcastController] Failed to batch delete episodes`, error)
          return text(c, 500, 'Failed to delete episodes')
        }
      })
      .post('/podcasts/episodes/batch/download', async (c) => {
        const user = c.get('user')!
        if (!canDownload(user)) {
          logger.warn(`[PodcastController] User "${user.username}" attempted to download episodes without permission`)
          return sendStatus(c, 403)
        }
        let resolved: Awaited<ReturnType<typeof deps.areas.podcasts.episodes.resolveMinimal>>
        try {
          resolved = await deps.areas.podcasts.episodes.resolveMinimal(c.get('body')?.episodes, user)
        } catch (error) {
          logger.error(`[PodcastController] Failed to resolve episodes for download`, error)
          return text(c, 500, 'Download failed')
        }
        if ('errorStatus' in resolved) return sendErrorResult(c, resolved)
        const entries = buildEpisodeZipFileEntries(resolved.resolvedEpisodes, resolved.matchedLibraryItemCount > 1)
        if (!entries.length) {
          logger.warn(`[PodcastController] No downloadable episode files found for user "${user.username}"`)
          return text(c, 404, 'No downloadable episode files found')
        }
        const filename = `PodcastEpisodes-${Date.now()}.zip`
        logger.info(`[PodcastController] User "${user.username}" requested zip download for ${entries.length} episode(s) "${filename}"`)
        return zipResponse(c, filename, entries)
      })
      .get('/podcasts/:id/checknew', requirePodcastItem, async (c) => {
        const user = c.get('user')!
        if (!isAdminOrUp(user.type)) {
          logger.error(`[PodcastController] Non-admin user "${user.username}" attempted to check/download episodes`)
          return sendStatus(c, 403)
        }
        const item = podcastItem(c)
        if (!item.media.feedURL) {
          logger.error(`[PodcastController] checkNewEpisodes no feed url for item ${item.id}`)
          return text(c, 400, 'Podcast has no rss feed url')
        }
        // Legacy `!isNaN(req.query.limit) ? Number(req.query.limit) : 3`: global isNaN coerces (a missing limit is 3, an empty one 0)
        const limit = qsQuery(c).limit as unknown as number
        const maxEpisodesToDownload = !isNaN(limit) ? Number(limit) : 3
        const newEpisodes = await deps.areas.podcasts.checkNew.checkAndDownloadNewEpisodes(item, maxEpisodesToDownload)
        return json(c, { episodes: newEpisodes || [] })
      })
      .get('/podcasts/:id/clear-queue', requirePodcastItem, (c) => {
        const user = c.get('user')!
        if (!isAdminOrUp(user.type)) {
          logger.error(`[PodcastController] Non-admin user "${user.username}" attempting to clear download queue`)
          return sendStatus(c, 403)
        }
        // The port logs, clears and emits `episode_download_queue_cleared` only when the queue holds something, as legacy's manager
        deps.ports.podcastDownloads.clearDownloadQueue(c.req.param('id'))
        return sendStatus(c, 200)
      })
      .get('/podcasts/:id/downloads', requirePodcastItem, (c) => json(c, { downloads: deps.ports.podcastDownloads.getEpisodeDownloadsInQueue(podcastItem(c).id) }))
      .post('/podcasts/:id/download-episodes', requirePodcastItem, (c) => {
        const user = c.get('user')!
        if (!isAdminOrUp(user.type)) {
          logger.error(`[PodcastController] Non-admin user "${user.username}" attempted to download episodes`)
          return sendStatus(c, 403)
        }
        const episodes = c.get('body')
        if (!Array.isArray(episodes) || !episodes.length) return sendStatus(c, 400)
        deps.ports.podcastDownloads.downloadEpisodes(podcastItem(c), episodes)
        return sendStatus(c, 200)
      })
      .post('/podcasts/:id/match-episodes', requirePodcastItem, async (c) => {
        const user = c.get('user')!
        if (!isAdminOrUp(user.type)) {
          logger.error(`[PodcastController] Non-admin user "${user.username}" attempted to download episodes`)
          return sendStatus(c, 403)
        }
        const overrideDetails = qsQuery(c).override === '1'
        const item = podcastItem(c)
        // shortcut: typed against the interface A7 is to provide; once A7 merges, type against its bag and drop the cast
        const matcher = deps.areas.metadata as unknown as PodcastEpisodeMatcher
        const episodesUpdated = await matcher.quickMatchPodcastEpisodes(item, { overrideDetails })
        if (episodesUpdated) deps.ports.realtime.libraryItemEmitter('item_updated', item)
        return json(c, { numEpisodesUpdated: episodesUpdated })
      })
      .get('/podcasts/:id/search-episode', requirePodcastItem, async (c) => {
        const rssFeedUrl = podcastItem(c).media.feedURL
        if (!rssFeedUrl) {
          logger.error(`[PodcastController] findEpisode: Podcast has no feed url`)
          return text(c, 400, 'Podcast does not have an RSS feed URL')
        }
        const searchTitle = qsQuery(c).title
        if (!searchTitle || typeof searchTitle !== 'string') return sendStatus(c, 500)
        // Legacy `podcastUtils.findMatchingEpisodes`: a failed fetch is no feed
        const feed = await getPodcastFeed(rssFeedUrl, deps.config).catch(() => null)
        return json(c, { episodes: findMatchingEpisodesInFeed(feed, searchTitle) || [] })
      })
      .get('/podcasts/:id/episode/:episodeId', requirePodcastItem, (c) => {
        const item = podcastItem(c)
        const episodeId = c.req.param('episodeId')
        const episode = item.media.podcastEpisodes.find((ep) => ep.id === episodeId)
        if (!episode) {
          logger.error(`[PodcastController] getEpisode episode ${episodeId} not found for item ${item.id}`)
          return sendStatus(c, 404)
        }
        return json(c, podcastEpisodeToOldJSON(episode, item.id))
      })
      .patch('/podcasts/:id/episode/:episodeId', requirePodcastItem, async (c) => {
        const item = podcastItem(c)
        const episode = item.media.podcastEpisodes.find((ep) => ep.id === c.req.param('episodeId'))
        if (!episode) return text(c, 404, 'Episode not found')
        await deps.areas.podcasts.episodes.updateEpisode(item, episode, c.get('body'))
        return json(c, libraryItemToOldJSONExpanded(item))
      })
      .delete('/podcasts/:id/episode/:episodeId', requirePodcastItem, async (c) => {
        const item = podcastItem(c)
        const episodeId = c.req.param('episodeId')
        const episode = item.media.podcastEpisodes.find((ep) => ep.id === episodeId)
        if (!episode) {
          logger.error(`[PodcastController] removeEpisode episode ${episodeId} not found for item ${item.id}`)
          return sendStatus(c, 404)
        }
        await deps.areas.podcasts.episodes.removeEpisode(item, episode, qsQuery(c).hard === '1')
        return json(c, libraryItemToOldJSON(item))
      })
      // Legacy `LibraryController.getOPMLFile`: the library's podcasts the user may see (explicit and tag rules), as OPML
      .get('/libraries/:id/opml', requireLibraryAccess, async (c) => {
        const library = c.get('library')!
        const rows = await deps.db
          // Legacy's columns and its association scope (mediaType 'podcast'): they make SQLite walk the author-names index (insertion order) as legacy does, not the mediaId index
          .select({
            id: podcasts.id,
            feedURL: podcasts.feedURL,
            title: podcasts.title,
            description: podcasts.description,
            itunesPageURL: podcasts.itunesPageURL,
            language: podcasts.language,
            libraryItemId: libraryItems.id,
            libraryId: libraryItems.libraryId
          })
          .from(podcasts)
          .innerJoin(libraryItems, and(eq(podcasts.id, libraryItems.mediaId), eq(libraryItems.mediaType, 'podcast'), eq(libraryItems.libraryId, library.id)))
          .where(userPermissionPodcastWhere(c.get('user')!))
        return c.body(generateOpml(rows), 200, { 'content-type': 'application/xml; charset=utf-8' })
      })
  )
}
