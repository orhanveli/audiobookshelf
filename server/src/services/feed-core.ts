import { asc, eq, inArray, sql } from 'drizzle-orm'
import type { Db } from '../db'
import { collections, feedEpisodes, feeds, libraryItems, playlists, series, type FeedEpisodeRow, type FeedRow } from '../db/schema'
import { logger } from '../lib/logger'
import type { Plan3Ports } from '../ports'
import { canAccessLibrary } from '../auth/library-access'
import { feedToOldJSONMinified } from '../serializers/feed'

export type FeedWithEpisodes = FeedRow & { feedEpisodes: FeedEpisodeRow[] }

/** The tables a feed's `entityType` names (legacy `Feed.getEntity`). */
const ENTITY_TABLES = { libraryItem: libraryItems, collection: collections, series, playlist: playlists } as const

/** Legacy `RssFeedManager`: the lookups and closing of feeds other areas need. Opening and serving feeds belong to the collections-feeds area. */
export class FeedCore {
  private readonly db: Db
  private readonly ports: Pick<Plan3Ports, 'realtime'>

  constructor({ db, ports }: { db: Db; ports: Pick<Plan3Ports, 'realtime'> }) {
    this.db = db
    this.ports = ports
  }

  /** Legacy `findFeedForEntityId` (entity: collection, playlist, series or library item id), with its episodes. */
  async findFeedForEntityId(entityId: string): Promise<FeedWithEpisodes | null> {
    const feed = (await this.db.select().from(feeds).where(eq(feeds.entityId, entityId)).limit(1))[0]
    return feed ? this.withEpisodes(feed) : null
  }

  /** Legacy `getFeed`'s lookup by `slug`, with its episodes. */
  async findFeedBySlug(slug: string): Promise<FeedWithEpisodes | null> {
    const feed = (await this.db.select().from(feeds).where(eq(feeds.slug, slug)).limit(1))[0]
    return feed ? this.withEpisodes(feed) : null
  }

  /** Legacy `closeFeedForEntityId`. */
  async closeFeedForEntityId(entityId: string): Promise<void> {
    const feed = (await this.db.select().from(feeds).where(eq(feeds.entityId, entityId)).limit(1))[0]
    if (feed) await this.closeFeed(feed)
  }

  /** Legacy `closeFeedsForEntityIds`: one feed after the other. */
  async closeFeedsForEntityIds(entityIds: string[]): Promise<void> {
    if (!entityIds.length) return
    for (const feed of await this.db.select().from(feeds).where(inArray(feeds.entityId, entityIds))) await this.closeFeed(feed)
  }

  private async withEpisodes(feed: FeedRow): Promise<FeedWithEpisodes> {
    // Legacy's include has no ORDER BY, which SQLite answers in table order.
    const feedEpisodeRows = await this.db.select().from(feedEpisodes).where(eq(feedEpisodes.feedId, feed.id)).orderBy(asc(sql`${feedEpisodes}.rowid`))
    return { ...feed, feedEpisodes: feedEpisodeRows }
  }

  /** Legacy `handleCloseFeed`: remove the feed, then tell the clients that may access the entity's library (`POST /api/feeds/:id/close`). */
  async closeFeed(feed: FeedRow): Promise<void> {
    const libraryId = await this.entityLibraryId(feed)
    this.db.transaction(
      (tx) => {
        tx.delete(feedEpisodes).where(eq(feedEpisodes.feedId, feed.id)).run()
        tx.delete(feeds).where(eq(feeds.id, feed.id)).run()
      },
      { behavior: 'immediate' }
    )
    if (libraryId) this.ports.realtime.emitter('rss_feed_closed', feedToOldJSONMinified(feed), (user) => canAccessLibrary(user, libraryId))
    logger.info(`[RssFeedManager] Closed RSS feed "${feed.feedURL}"`)
  }

  private async entityLibraryId(feed: FeedRow): Promise<string | null> {
    const table = ENTITY_TABLES[feed.entityType as keyof typeof ENTITY_TABLES]
    if (!table || !feed.entityId) return null
    return (await this.db.select({ libraryId: table.libraryId }).from(table).where(eq(table.id, feed.entityId)).limit(1))[0]?.libraryId ?? null
  }
}
