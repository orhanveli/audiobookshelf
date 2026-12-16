import { describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { canAccessLibrary } from '../../src/auth/library-access'
import { collections, feedEpisodes, feeds, libraryItems } from '../../src/db/schema'
import { feedToOldJSONMinified } from '../../src/serializers/feed'
import { FeedCore } from '../../src/services/feed-core'
import type { AuthedUser } from '../../src/services/tokens'
import { makeApp, useTempDir } from '../auth/helpers'
import { fixtureItemIds, fixtureUser } from '../helpers/fixture-items'
import { recordingPorts } from '../helpers/recording-ports'

useTempDir()

async function setup() {
  const { deps } = await makeApp()
  const { ports, calls } = recordingPorts()
  return { deps, calls, feedCore: new FeedCore({ db: deps.db, ports }) }
}

describe('FeedCore.findFeedForEntityId / findFeedBySlug (legacy RssFeedManager.findFeedForEntityId, getFeed)', () => {
  test('the fixture book has its feed with 2 episodes', async () => {
    const { feedCore } = await setup()
    const feed = (await feedCore.findFeedForEntityId(fixtureItemIds().book1))!
    expect(feed.slug).toBe('fixture-feed')
    expect(feed.entityType).toBe('libraryItem')
    expect(feed.feedEpisodes).toHaveLength(2)
    expect((await feedCore.findFeedBySlug('fixture-feed'))!.id).toBe(feed.id)
  })

  test('unknown entity or slug: null', async () => {
    const { feedCore } = await setup()
    expect(await feedCore.findFeedForEntityId(fixtureItemIds().solo)).toBeNull()
    expect(await feedCore.findFeedBySlug('nope')).toBeNull()
  })
})

describe('FeedCore.closeFeedForEntityId (legacy RssFeedManager.closeFeedForEntityId, handleCloseFeed)', () => {
  test('deletes the feed and its episodes and emits one rss_feed_closed', async () => {
    const { deps, calls, feedCore } = await setup()
    const before = (await deps.db.select().from(feeds))[0]!
    await feedCore.closeFeedForEntityId(fixtureItemIds().book1)
    expect(await deps.db.select().from(feeds)).toHaveLength(0)
    expect(await deps.db.select().from(feedEpisodes)).toHaveLength(0)
    const emits = calls.filter((c) => c.method === 'emitter')
    expect(emits).toHaveLength(1)
    expect(emits[0]!.port).toBe('realtime')
    const [event, payload, filter] = emits[0]!.args as [string, unknown, (user: AuthedUser) => boolean]
    expect(event).toBe('rss_feed_closed')
    expect(payload).toEqual(feedToOldJSONMinified(before))
    // Library filter: the entity's library (legacy `user.checkCanAccessLibrary(entity.libraryId)`).
    const libraryId = (await deps.db.select().from(libraryItems).where(eq(libraryItems.id, fixtureItemIds().book1)))[0]!.libraryId!
    for (const username of ['root', 'user', 'restricted']) {
      const user = await fixtureUser(deps, username)
      expect(filter(user)).toBe(canAccessLibrary(user, libraryId))
    }
    expect(filter(await fixtureUser(deps, 'restricted'))).toBe(true) // the fixture's restricted user holds the book library
  })

  test('an entity with no feed: nothing happens', async () => {
    const { deps, calls, feedCore } = await setup()
    await feedCore.closeFeedForEntityId(fixtureItemIds().solo)
    expect(await deps.db.select().from(feeds)).toHaveLength(1)
    expect(calls).toEqual([])
  })

  test('a feed whose entity is gone is still deleted, without an emit (legacy emits only when the entity has a libraryId)', async () => {
    const { deps, calls, feedCore } = await setup()
    await deps.db.update(feeds).set({ entityId: 'gone' })
    await feedCore.closeFeedForEntityId('gone')
    expect(await deps.db.select().from(feeds)).toHaveLength(0)
    expect(calls).toEqual([])
  })
})

describe('FeedCore.closeFeedsForEntityIds', () => {
  test('closes the feeds of a collection and of an item, one emit each', async () => {
    const { deps, calls, feedCore } = await setup()
    const collection = (await deps.db.select().from(collections))[0]!
    const now = new Date()
    await deps.db.insert(feeds).values({ id: 'feed-col', slug: 'col', entityType: 'collection', entityId: collection.id, title: 'c', createdAt: now, updatedAt: now })
    await feedCore.closeFeedsForEntityIds([collection.id, fixtureItemIds().book1, 'unknown'])
    expect(await deps.db.select().from(feeds)).toHaveLength(0)
    expect(calls.filter((c) => c.method === 'emitter').map((c) => (c.args[1] as { entityType: string }).entityType).sort()).toEqual(['collection', 'libraryItem'])
  })
})
