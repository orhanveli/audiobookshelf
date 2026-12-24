import { eq } from 'drizzle-orm'
import { libraryItems, podcasts } from '../../db/schema'
import type { BaseDeps } from '../../deps'
import { logger } from '../../lib/logger'
import { isStopping } from '../../lib/outgoing'
import { getPodcastFeed, type RssPodcastEpisode } from '../../lib/podcast-feed'
import type { LibraryItemExpanded, PodcastExpanded } from '../library-items'

export type PodcastItem = LibraryItemExpanded & { media: PodcastExpanded }

/**
 * What A7 provides (`deps.areas.metadata`, request time): legacy `Scanner.quickMatchPodcastEpisodes(item, { overrideDetails })`, which
 * updates the item's episodes in place and answers how many changed.
 */
export interface PodcastEpisodeMatcher {
  quickMatchPodcastEpisodes(item: LibraryItemExpanded, options: { overrideDetails?: boolean }): Promise<number>
}

/** Legacy `Podcast.checkHasEpisodeByFeedEpisode`: an episode with the feed episode's guid (`extraData.guid`) or enclosure URL. */
function hasFeedEpisode(item: PodcastItem, feedEpisode: RssPodcastEpisode): boolean {
  const guid = feedEpisode.guid
  const url = feedEpisode.enclosure.url
  return item.media.podcastEpisodes.some((ep) => (!!ep.extraData?.guid && ep.extraData.guid === guid) || (!!ep.enclosureURL && ep.enclosureURL === url))
}

/** Legacy `PodcastManager` new-episode checks: `checkPodcastForNewEpisodes` (also for Plan 3's cron) and `checkAndDownloadNewEpisodes`. */
export class PodcastCheckNewService {
  constructor(private readonly deps: Pick<BaseDeps, 'db' | 'config' | 'ports'>) {}

  /**
   * Legacy `checkPodcastForNewEpisodes(item, dateToCheckForEpisodesAfter, maxNewEpisodes = 3)`: the feed's episodes published after the
   * date (Unix ms) that the podcast does not have yet, the first `maxNewEpisodes` of them when it is positive; null (logged) without a
   * feed URL or a feed with episodes. The fetch races legacy's fallback timer (`PODCAST_DOWNLOAD_TIMEOUT` + 1 s).
   */
  async checkPodcastForNewEpisodes(item: PodcastItem, dateToCheckForEpisodesAfter: number, maxNewEpisodes = 3): Promise<RssPodcastEpisode[] | null> {
    const { media } = item
    if (!media.feedURL) {
      logger.error(`[PodcastManager] checkPodcastForNewEpisodes no feed url for ${media.title} (ID: ${item.id})`)
      return null
    }
    const timeoutMs = this.deps.config.podcastDownloadTimeout + 1000
    let timer: ReturnType<typeof setTimeout> | undefined
    const feed = await Promise.race([
      getPodcastFeed(media.feedURL, this.deps.config),
      new Promise<never>((_, reject) => {
        // The added second is to make sure that axios can fail first and only falls back later
        timer = setTimeout(() => reject(new Error('Timeout. getPodcastFeed seemed to timeout but not triggering the timeout.')), timeoutMs)
      })
    ])
      .catch((error) => {
        logger.error(`[PodcastManager] checkPodcastForNewEpisodes failed to fetch feed for ${media.title} (ID: ${item.id}):`, error)
        return null
      })
      .finally(() => clearTimeout(timer))

    if (!feed?.episodes) {
      if (!isStopping()) logger.error(`[PodcastManager] checkPodcastForNewEpisodes invalid feed payload for ${media.title} (ID: ${item.id})`, feed)
      return null
    }

    // Filter new and not already has (legacy's `null > n` coerces a null `publishedAt` to 0: newer only than a negative date)
    let newEpisodes = feed.episodes.filter((ep) => (ep.publishedAt ?? 0) > dateToCheckForEpisodesAfter && !hasFeedEpisode(item, ep))
    if (maxNewEpisodes > 0) newEpisodes = newEpisodes.slice(0, maxNewEpisodes)
    return newEpisodes
  }

  /**
   * Legacy `checkAndDownloadNewEpisodes` (`GET /podcasts/:id/checknew`): the new episodes since `lastEpisodeCheck` are queued through the
   * download port (`isAutoDownload` false), then `lastEpisodeCheck` and the item's `updatedAt` are saved and `item_updated` is emitted.
   */
  async checkAndDownloadNewEpisodes(item: PodcastItem, maxEpisodesToDownload: number): Promise<RssPodcastEpisode[]> {
    const lastEpisodeCheck = item.media.lastEpisodeCheck?.valueOf() || 0
    const lastEpisodeCheckDate = lastEpisodeCheck > 0 ? item.media.lastEpisodeCheck : 'Never'
    logger.info(`[PodcastManager] checkAndDownloadNewEpisodes for "${item.media.title}" - Last episode check: ${lastEpisodeCheckDate}`)

    const newEpisodes = await this.checkPodcastForNewEpisodes(item, lastEpisodeCheck, maxEpisodesToDownload)
    if (newEpisodes?.length) {
      logger.info(`[PodcastManager] Found ${newEpisodes.length} new episodes for podcast "${item.media.title}" - starting download`)
      this.deps.ports.podcastDownloads.downloadEpisodes(item, newEpisodes, false)
    } else {
      logger.info(`[PodcastManager] No new episodes found for podcast "${item.media.title}"`)
    }

    // The feed was cut off, or the downloads are dropped: with the date saved, the next check would not find these episodes.
    if (!isStopping()) await this.finishEpisodeCheck(item)
    return newEpisodes || []
  }

  /**
   * How both legacy checks end: two saves, the podcast (`lastEpisodeCheck`, `updatedAt`), then the item with `updatedAt` marked changed, and
   * `item_updated`. `autoDownloadEpisodes` is saved only when the check changed it, as Sequelize does: a user may have changed it meanwhile.
   */
  async finishEpisodeCheck(item: PodcastItem, changes: { autoDownloadEpisodes?: boolean } = {}): Promise<void> {
    const { db, ports } = this.deps
    Object.assign(item.media, changes, { lastEpisodeCheck: new Date(), updatedAt: new Date() })
    const { lastEpisodeCheck, updatedAt } = item.media
    await db.update(podcasts).set({ ...changes, lastEpisodeCheck, updatedAt }).where(eq(podcasts.id, item.media.id))
    item.updatedAt = new Date()
    await db.update(libraryItems).set({ updatedAt: item.updatedAt }).where(eq(libraryItems.id, item.id))

    ports.realtime.libraryItemEmitter('item_updated', item)
  }
}
