import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import { checkCanAccessLibraryItem } from '../../auth/item-access'
import type { Db } from '../../db'
import { libraryItems, mediaProgresses, type UserRow } from '../../db/schema'
import type { Plan3Ports } from '../../ports'
import { feedToOldJSONMinified } from '../../serializers/feed'
import { libraryItemToOldJSON, libraryItemToOldJSONExpanded } from '../../serializers/library-item'
import { mediaProgressToOldJSON } from '../../serializers/media-progress'
import type { FeedCore } from '../feed-core'
import type { LibraryItemExpanded, LibraryItemService } from '../library-items'
import type { ShareRegistry } from '../share-registry'

/** The query values legacy `findOne` reads, as Express's `req.query` holds them. */
export interface FindOneQuery {
  expanded?: unknown
  include?: string
  episode?: unknown
}

export type BatchGetResult = { status: 403; message?: string } | { libraryItems: ReturnType<typeof libraryItemToOldJSONExpanded>[] }

/** Legacy `LibraryItemController.findOne` and `batchGet`. */
export class ItemReadService {
  private readonly db: Db
  private readonly libraryItems: LibraryItemService
  private readonly feeds: FeedCore
  private readonly shares: ShareRegistry
  private readonly ports: Pick<Plan3Ports, 'podcastDownloads'>

  constructor(deps: { db: Db; libraryItems: LibraryItemService; feeds: FeedCore; shares: ShareRegistry; ports: Pick<Plan3Ports, 'podcastDownloads'> }) {
    this.db = deps.db
    this.libraryItems = deps.libraryItems
    this.feeds = deps.feeds
    this.shares = deps.shares
    this.ports = deps.ports
  }

  /**
   * `LibraryItemController.batchScan` (`:820`): ids as Sequelize's `id: libraryItemIds` matches them (a string is one id; an object
   * or array entry makes the query throw, so the process exits in legacy); the rows in table order.
   */
  async batchScanItems(libraryItemIds: unknown): Promise<Array<{ id: string; libraryId: string | null; isFile: boolean | null }> | 'crash'> {
    const list = Array.isArray(libraryItemIds) ? libraryItemIds : [libraryItemIds]
    if (list.some((id) => id !== null && typeof id === 'object')) return 'crash'
    const ids = list.filter((id): id is string => typeof id === 'string')
    if (!ids.length) return []
    return this.db
      .select({ id: libraryItems.id, libraryId: libraryItems.libraryId, isFile: libraryItems.isFile })
      .from(libraryItems)
      .where(inArray(libraryItems.id, ids))
      .orderBy(sql`rowid`)
  }

  /** `LibraryItemController.js:60-110`. `query.expanded == 1` is JavaScript's loose equality, as legacy compares it. */
  async findOne(user: UserRow, item: LibraryItemExpanded, query: FindOneQuery): Promise<object> {
    if (Number(String(query.expanded)) !== 1) return libraryItemToOldJSON(item)

    const includeEntities = (query.include || '').split(',')
    const json: Record<string, unknown> & ReturnType<typeof libraryItemToOldJSONExpanded> = libraryItemToOldJSONExpanded(item)

    if (includeEntities.includes('progress')) {
      json.userMediaProgress = await this.userMediaProgress(user.id, item.id, query.episode || null)
    }

    if (includeEntities.includes('rssfeed')) {
      const feed = await this.feeds.findFeedForEntityId(item.id)
      json.rssFeed = feed ? feedToOldJSONMinified(feed) : null
    }

    if (json.mediaType === 'book' && (user.type === 'root' || user.type === 'admin') && includeEntities.includes('share')) {
      json.mediaItemShare = this.shares.findByMediaItemId(item.media.id)
    }

    if (json.mediaType === 'podcast' && includeEntities.includes('downloads')) {
      json.episodeDownloadsQueued = this.ports.podcastDownloads.getEpisodeDownloadsInQueue(item.id)
      const current = this.ports.podcastDownloads.currentDownload()
      if (current?.libraryItemId === item.id) json.episodesDownloading = [current]
    }

    return json
  }

  /**
   * `LibraryItemController.js:740-755`. `libraryItemIds` is legacy's `req.body.libraryItemIds || []`: anything without a length
   * is a 403, a string is one id (Sequelize `id = ?`), an array is `id IN (...)`. Non-string array entries and a non-array
   * object with a length match nothing (legacy: Sequelize throws and the process exits; deviation row in porting/items.md).
   */
  async batchGet(user: UserRow, libraryItemIds: unknown): Promise<BatchGetResult> {
    const raw = (libraryItemIds || []) as { length?: number }
    if (!raw.length) return { status: 403, message: 'Invalid payload' }
    const ids = Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string') : typeof raw === 'string' ? [raw] : []
    const items = ids.length ? await this.libraryItems.findAllExpandedWhere({ ids }) : []
    if (items.some((item) => !checkCanAccessLibraryItem(user, item))) return { status: 403 }
    return { libraryItems: items.map(libraryItemToOldJSONExpanded) }
  }

  /**
   * Legacy `User.getOldMediaProgress(libraryItemId, episodeId)`: the first of the user's progress rows for the item (and episode),
   * in the order `authMiddleware`'s `include: mediaProgress` loads them (fixed to index order, as `userLoginResponse` does).
   */
  private async userMediaProgress(userId: string, libraryItemId: string, episodeId: unknown) {
    const rows = await this.db
      .select()
      .from(mediaProgresses)
      .where(and(eq(mediaProgresses.userId, userId), sql`json_extract(${mediaProgresses.extraData}, '$.libraryItemId') = ${libraryItemId}`))
      .orderBy(asc(mediaProgresses.mediaItemId), asc(mediaProgresses.isFinished), asc(mediaProgresses.currentTime), sql`rowid`)
    const match = rows.find((mp) => !episodeId || mp.mediaItemId === episodeId)
    return match ? mediaProgressToOldJSON(match) : null
  }
}
