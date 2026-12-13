import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { FeedEpisodeRow, FeedRow } from '../../src/db/schema'
import { LEGACY_MIME_TYPES } from '../../src/lib/legacy-mime-types'
import { mimeLookup } from '../../src/lib/rss'
import { buildFeedXml } from '../../src/serializers/feed-xml'
import { makeApp, useTempDir } from '../auth/helpers'

useTempDir()

// @ts-expect-error legacy CommonJS, no types
const legacyMime = (await import('../../../legacy/node_modules/mime-types')).default as { types: Record<string, string>; lookup(path: string): string | false }

// Legacy's own models are the oracle: `Feed.buildXml` and `FeedEpisode.getRSSData` on plain objects (the models are not initialized,
// so their prototypes carry no Sequelize attribute accessors).
// @ts-expect-error legacy CommonJS, no types
const LegacyFeed = (await import('../../../legacy/server/models/Feed')).default as { prototype: { buildXml(hostPrefix: string): string } }
// @ts-expect-error legacy CommonJS, no types
const LegacyFeedEpisode = (await import('../../../legacy/server/models/FeedEpisode')).default as { prototype: object }

const HOST = 'http://localhost:3333/audiobookshelf'
const legacyXml = (feed: FeedRow & { feedEpisodes: FeedEpisodeRow[] }, now: Date) => {
  const legacy = Object.assign(Object.create(LegacyFeed.prototype), { ...feed, feedEpisodes: feed.feedEpisodes.map((ep) => Object.assign(Object.create(LegacyFeedEpisode.prototype), ep)) })
  // Legacy takes `lastBuildDate` from `new Date()`.
  return (legacy.buildXml(HOST) as string).replace(/<lastBuildDate>[^<]*<\/lastBuildDate>/, `<lastBuildDate>${now.toUTCString()}</lastBuildDate>`)
}

describe('buildFeedXml (legacy Feed.buildXml)', () => {
  test('the fixture feed equals the XML legacy served (test/fixtures/feed.xml) byte for byte', async () => {
    const captured = readFileSync(join(import.meta.dir, '../fixtures/feed.xml'), 'utf8')
    const now = new Date(captured.match(/<lastBuildDate>([^<]*)<\/lastBuildDate>/)![1]!)
    const { deps } = await makeApp()
    const feed = (await deps.feeds.findFeedBySlug('fixture-feed'))!
    expect(buildFeedXml(feed, HOST, now)).toBe(captured)
  })

  test('every optional element, escaping and CDATA splitting equal legacy', () => {
    const at = new Date('2026-12-01T10:00:00.000Z')
    const now = new Date('2026-12-09T08:00:00.000Z')
    const episode = (over: Partial<FeedEpisodeRow>): FeedEpisodeRow => ({
      id: 'ep',
      title: 'Track <1> & "one"',
      author: 'Writer & Co',
      description: 'Ends with ]]> and <b>tags</b>',
      siteURL: '/item/x',
      enclosureURL: '/feed/s/item/ep/media.m4b',
      enclosureType: 'audio/mp4',
      enclosureSize: 123,
      pubDate: 'Tue, 08 Dec 2026 21:18:30 GMT',
      season: '2',
      episode: '7',
      episodeType: 'full',
      duration: 12.6,
      filePath: '/media/x.m4b',
      explicit: true,
      createdAt: at,
      updatedAt: at,
      feedId: 'f',
      ...over
    })
    const feed: FeedRow & { feedEpisodes: FeedEpisodeRow[] } = {
      id: 'f',
      slug: 's',
      entityType: 'collection',
      entityId: 'c',
      entityUpdatedAt: at,
      serverAddress: 'http://localhost:3333',
      feedURL: '/feed/s',
      imageURL: '/feed/s/cover.jpg?ts=1',
      siteURL: '/collection/c',
      title: 'Title & <more> \'quoted\'',
      description: 'A ]]> B ]]>',
      author: 'Author One, Author Two & more',
      podcastType: 'episodic',
      language: 'de',
      ownerName: null,
      ownerEmail: 'owner@example.com',
      explicit: true,
      preventIndexing: false,
      coverPath: '/x/cover.jpg',
      createdAt: at,
      updatedAt: at,
      userId: 'u',
      feedEpisodes: [
        episode({}),
        episode({ id: 'ep2', title: null, author: null, description: '', season: null, episode: null, episodeType: null, enclosureSize: null, enclosureType: null, duration: null, explicit: false, pubDate: null }),
        episode({ id: 'ep3', pubDate: 'not a date' })
      ]
    }
    expect(buildFeedXml(feed, HOST, now)).toBe(legacyXml(feed, now))
    const bare = { ...feed, title: null, description: null, author: null, language: null, podcastType: null, ownerEmail: null, explicit: null, preventIndexing: true, feedEpisodes: [] }
    expect(buildFeedXml(bare, HOST, now)).toBe(legacyXml(bare, now))
  })
})

describe("enclosure type fallback (legacy rss: mime.lookup(item.enclosure.url))", () => {
  test("the table equals legacy mime-types' extension table", () => {
    expect({ ...LEGACY_MIME_TYPES }).toEqual({ ...legacyMime.types })
  })

  test('lookup matches legacy for URLs, upper case, no extension and unknown extensions', () => {
    for (const url of ['https://h/feed/s/item/1/media.mp3', '/feed/s/item/1/media.M4A', 'media.m4b', 'media.flac', 'media.OGG', 'media', 'media.', 'mp3', '.mp3', 'https://h/a.b/media', 'media.nope']) {
      expect(mimeLookup(url)).toBe(legacyMime.lookup(url))
    }
  })
})
