import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test, type Mock } from 'bun:test'
import { PODCAST_FEED_XML } from '../../../contract/stubs/podcasts'
import type { AppConfig } from '../../src/config'
import { findMatchingEpisodesInFeed, getPodcastFeed, parsePodcastRssFeedXml } from '../../src/lib/podcast-feed'
import legacy from '../fixtures/podcast-feed.json'
import { EPISODE_SEARCHES } from './opml-podcasts'

const GUARDED: AppConfig['ssrf'] = { disabled: false, whitelist: [], expProxySupport: false }
const cfg = (ssrf = { ...GUARDED, whitelist: ['127.0.0.1'] }) => ({ ssrf, podcastDownloadTimeout: 5000 })

let errors: Mock<typeof console.error>
beforeEach(() => {
  errors = spyOn(console, 'error').mockImplementation(() => {})
  spyOn(console, 'warn').mockImplementation(() => {})
  spyOn(console, 'debug').mockImplementation(() => {})
  spyOn(console, 'info').mockImplementation(() => {})
})
afterEach(() => {
  errors.mockRestore()
  ;(console.warn as Mock<typeof console.warn>).mockRestore()
  ;(console.debug as Mock<typeof console.debug>).mockRestore()
  ;(console.info as Mock<typeof console.info>).mockRestore()
})

describe('parsePodcastRssFeedXml (legacy utils/podcastUtils.js)', () => {
  test('the stub feed parses to legacy JSON, keys in legacy order', async () => {
    // JSON text equality also checks key order
    expect(JSON.stringify(await parsePodcastRssFeedXml(PODCAST_FEED_XML))).toBe(JSON.stringify(legacy.full))
  })

  test('excludeEpisodeMetadata gives the metadata and the item count', async () => {
    expect(JSON.stringify(await parsePodcastRssFeedXml(PODCAST_FEED_XML, true))).toBe(JSON.stringify(legacy.metadataOnly))
  })

  test('itunes:duration as HH:MM:SS, MM:SS and seconds; HTML sanitized; enclosure and media:content', async () => {
    const episodes = (await parsePodcastRssFeedXml(PODCAST_FEED_XML))!.podcast.episodes!
    expect(episodes.map((e) => [e.duration, e.durationSeconds])).toEqual([['01:02:03', 3723], ['45:30', 2730], ['1800', 1800]])
    expect(episodes[0]!.description).toBe('<p>Full <a href="https://example.com">notes</a></p>')
    expect(episodes[1]!.description).toBe('<p>Second <b>episode</b></p>')
    expect(episodes[0]!.enclosure).toEqual({ url: 'https://example.com/stub/episode-1.mp3', length: '1234', type: 'audio/mpeg' })
    expect(episodes[2]!.enclosure).toEqual({ url: 'https://example.com/stub/episode-3.m4a', type: 'audio/x-m4a', fileSize: '999' })
  })

  test('a body that is not RSS is null, with legacy log line', async () => {
    expect(await parsePodcastRssFeedXml('<html><body>no</body></html>')).toBeNull()
    expect(errors.mock.calls.some((c) => c[1] === '[podcastUtils] Invalid XML or RSS feed')).toBe(true)
    expect(await parsePodcastRssFeedXml('not xml at all <')).toBeNull()
    expect(await parsePodcastRssFeedXml('')).toBeNull()
  })

  test('a channel without items is null', async () => {
    expect(await parsePodcastRssFeedXml('<rss><channel><title>x</title></channel></rss>')).toBeNull()
    expect(errors.mock.calls.some((c) => c[1] === '[podcastUtil] Invalid podcast no episodes')).toBe(true)
  })
})

describe('findMatchingEpisodesInFeed (legacy fuse.js search)', () => {
  test.each(EPISODE_SEARCHES)('%s matches the episodes legacy matches, in its order', async (title) => {
    const feed = (await parsePodcastRssFeedXml(PODCAST_FEED_XML))!.podcast
    expect(findMatchingEpisodesInFeed(feed, title)!.map((m) => m.episode.title)).toEqual((legacy.matches as Record<string, string[]>)[title]!)
  })

  test('a feed without episodes is null', () => {
    expect(findMatchingEpisodesInFeed(null, 'x')).toBeNull()
  })
})

describe('getPodcastFeed', () => {
  let server: ReturnType<typeof Bun.serve>
  let seen: Headers | null = null
  beforeAll(() => {
    server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req) {
        seen = req.headers
        const path = new URL(req.url).pathname
        if (path === '/feed.xml') return new Response(PODCAST_FEED_XML, { headers: { 'content-type': 'application/rss+xml' } })
        if (path === '/latin1.xml') {
          const xml = PODCAST_FEED_XML.replace('<title>Stub Podcast</title>', '<title>Café</title>')
          return new Response(Buffer.from(xml, 'latin1'), { headers: { 'content-type': 'text/xml; charset=ISO-8859-1' } })
        }
        if (path === '/empty.xml') return new Response('')
        return new Response('boom', { status: 500 })
      }
    })
  })
  afterAll(() => server.stop(true))

  test('fetches, parses, sets feedUrl to the requested URL and sends legacy headers', async () => {
    const url = `http://127.0.0.1:${server.port}/feed.xml`
    const feed = await getPodcastFeed(url, cfg())
    expect(feed!.metadata.feedUrl).toBe(url)
    expect(feed!.episodes!.length).toBe(3)
    expect(seen!.get('user-agent')).toBe('audiobookshelf (+https://audiobookshelf.org; like iTMS)')
    expect(seen!.get('accept')).toBe('application/rss+xml, application/xhtml+xml, application/xml, */*;q=0.8')
  })

  test('excludeEpisodeMetadata counts the items', async () => {
    const feed = await getPodcastFeed(`http://127.0.0.1:${server.port}/feed.xml`, cfg(), true)
    expect(feed!.numEpisodes).toBe(4)
    expect(feed!.episodes).toBeUndefined()
  })

  test('an ISO-8859-1 feed is decoded as latin1', async () => {
    expect((await getPodcastFeed(`http://127.0.0.1:${server.port}/latin1.xml`, cfg()))!.metadata.title).toBe('Café')
  })

  test('a non-2xx answer or an empty body is null', async () => {
    expect(await getPodcastFeed(`http://127.0.0.1:${server.port}/error.xml`, cfg())).toBeNull()
    expect(errors.mock.calls.some((c) => c[1] === '[podcastUtils] getPodcastFeed Error')).toBe(true)
    expect(await getPodcastFeed(`http://127.0.0.1:${server.port}/empty.xml`, cfg())).toBeNull()
    expect(errors.mock.calls.some((c) => c[1] === `[podcastUtils] getPodcastFeed: Invalid podcast feed request response (http://127.0.0.1:${server.port}/empty.xml)`)).toBe(true)
  })

  test('an SSRF-blocked URL is null, with legacy log line and the filter error', async () => {
    expect(await getPodcastFeed(`http://127.0.0.1:${server.port}/feed.xml`, cfg(GUARDED))).toBeNull()
    const call = errors.mock.calls.find((c) => c[1] === '[podcastUtils] getPodcastFeed Error')!
    expect((call[2] as Error).message).toBe('Call to 127.0.0.1 is blocked.')
  })
})
