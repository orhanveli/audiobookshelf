import { describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { feedEpisodes, feeds } from '../../src/db/schema'
import { feedToOldJSON, feedToOldJSONMinified } from '../../src/serializers/feed'
import { makeApp, useTempDir } from '../auth/helpers'
import { asJson } from '../helpers/fixture-items'

useTempDir()

// Key lists copied from legacy models/Feed.js toOldJSON / toOldJSONMinified and models/FeedEpisode.js getOldEpisode.
const KEYS = ['id', 'slug', 'userId', 'entityType', 'entityId', 'entityUpdatedAt', 'coverPath', 'meta', 'serverAddress', 'feedUrl', 'episodes', 'createdAt', 'updatedAt']
const META_KEYS = ['title', 'description', 'author', 'imageUrl', 'feedUrl', 'link', 'explicit', 'type', 'language', 'preventIndexing', 'ownerName', 'ownerEmail']
const EPISODE_KEYS = ['id', 'title', 'description', 'enclosure', 'pubDate', 'link', 'author', 'explicit', 'duration', 'season', 'episode', 'episodeType', 'fullPath']
const MINIFIED_KEYS = ['id', 'entityType', 'entityId', 'feedUrl', 'meta']
const MINIFIED_META_KEYS = ['title', 'description', 'preventIndexing', 'ownerName', 'ownerEmail']

async function fixtureFeed() {
  const { deps } = await makeApp()
  const feed = (await deps.db.select().from(feeds))[0]!
  const episodes = await deps.db.select().from(feedEpisodes).where(eq(feedEpisodes.feedId, feed.id))
  return { feed, episodes }
}

describe('feedToOldJSON (legacy Feed.toOldJSON)', () => {
  test('keys in legacy order, with the episodes in old shape', async () => {
    const { feed, episodes } = await fixtureFeed()
    const json = feedToOldJSON({ ...feed, feedEpisodes: episodes })
    expect(Object.keys(json)).toEqual(KEYS)
    expect(Object.keys(json.meta)).toEqual(META_KEYS)
    expect(json.episodes).toHaveLength(2)
    expect(Object.keys(json.episodes[0]!)).toEqual(EPISODE_KEYS)
    expect(Object.keys(json.episodes[0]!.enclosure)).toEqual(['url', 'size', 'type'])
  })

  test('values: dates are epoch ms, meta mirrors the columns, feedUrl repeats meta.feedUrl', async () => {
    const { feed, episodes } = await fixtureFeed()
    const json = asJson(feedToOldJSON({ ...feed, feedEpisodes: episodes }))
    expect(json).toMatchObject({
      id: feed.id,
      slug: 'fixture-feed',
      entityType: 'libraryItem',
      entityId: feed.entityId,
      entityUpdatedAt: feed.entityUpdatedAt!.valueOf(),
      createdAt: feed.createdAt.valueOf(),
      updatedAt: feed.updatedAt.valueOf(),
      serverAddress: 'http://localhost:3333',
      feedUrl: feed.feedURL,
      meta: { feedUrl: feed.feedURL, imageUrl: feed.imageURL, link: feed.siteURL, type: feed.podcastType, preventIndexing: true }
    })
    expect(json.episodes[0]).toMatchObject({ enclosure: { url: episodes[0]!.enclosureURL, size: episodes[0]!.enclosureSize, type: episodes[0]!.enclosureType }, link: episodes[0]!.siteURL, fullPath: episodes[0]!.filePath })
  })

  test('without loaded episodes: episodes []; no entityUpdatedAt / coverPath: null', async () => {
    const { feed } = await fixtureFeed()
    const json = feedToOldJSON({ ...feed, entityUpdatedAt: null, coverPath: '' })
    expect(json.episodes).toEqual([])
    expect(json.entityUpdatedAt).toBeNull()
    expect(json.coverPath).toBeNull()
  })
})

describe('feedToOldJSONMinified (legacy Feed.toOldJSONMinified)', () => {
  test('keys in legacy order', async () => {
    const { feed } = await fixtureFeed()
    const json = feedToOldJSONMinified(feed)
    expect(Object.keys(json)).toEqual(MINIFIED_KEYS)
    expect(Object.keys(json.meta)).toEqual(MINIFIED_META_KEYS)
    expect(json).toMatchObject({ id: feed.id, entityId: feed.entityId, feedUrl: feed.feedURL })
  })
})
