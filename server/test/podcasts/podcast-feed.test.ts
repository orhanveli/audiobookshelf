import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test, type Mock } from 'bun:test'
import { EventEmitter } from 'node:events'
import type http from 'node:http'
import { PassThrough } from 'node:stream'
import { gzipSync } from 'node:zlib'
import { PODCAST_FEED_XML } from '../../../contract/stubs/podcasts'
import type { AppConfig } from '../../src/config'
import { findMatchingEpisodesInFeed, getPodcastFeed, parsePodcastRssFeedXml } from '../../src/lib/podcast-feed'
import { ProtocolChangeError, type SafeFetchHooks } from '../../src/lib/safe-fetch'
import legacy from '../fixtures/podcast-feed.json'
import { CONTROL_CHAR_FEED_XML, EPISODE_SEARCHES } from './opml-podcasts'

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

  test('numeric references to control characters, noncharacters and lone surrogates parse as legacy (sax 1.2.4, P2-R37)', async () => {
    expect(JSON.stringify(await parsePodcastRssFeedXml(CONTROL_CHAR_FEED_XML))).toBe(JSON.stringify(legacy.controlChars))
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

  test('a feed with a bare & is parsed, everything else in it unchanged (upstream #4803)', async () => {
    const xml = (title: string) => `<rss><channel><title>${title}</title><description><![CDATA[<p>Q&A &amp; more</p>]]></description>
      <item><title>R&amp;B &#38; &lt;x&gt;</title><enclosure url="https://a.test/e.mp3?a=1&b=2&amp;c=3"/></item></channel></rss>`
    const { podcast } = (await parsePodcastRssFeedXml(xml('Crash & Smile &nbsp;')))!
    expect(podcast.metadata.title).toBe('Crash & Smile &nbsp;')
    expect(podcast.metadata.description).toBe('<p>Q&amp;A &amp; more</p>')
    expect(podcast.episodes!.map((e) => [e.title, e.enclosure.url])).toEqual([['R&B & <x>', 'https://a.test/e.mp3?a=1&b=2&c=3']])
  })

  test('a broken feed without a bare & is parsed once, a hostile one is given up quickly', async () => {
    expect(await parsePodcastRssFeedXml('<rss><channel>&amp;')).toBeNull()
    expect(errors.mock.calls.filter((c) => c[1] === '[xmlToJSON] Error')).toHaveLength(1)
    const start = Date.now()
    expect(await parsePodcastRssFeedXml(`<rss>&${'<![CDATA['.repeat(200_000)}`)).toBeNull()
    expect(await parsePodcastRssFeedXml(`<rss>${'&a'.repeat(200_000)}`)).toBeNull()
    expect(Date.now() - start).toBeLessThan(4000)
  })

  /** The feed of one channel and one episode with these elements. */
  const feedOf = async (channel: string, item: string) => (await parsePodcastRssFeedXml(`<rss><channel>${channel}<item><enclosure url="https://a.test/e.mp3"/>${item}</item></channel></rss>`))!.podcast

  test('itunes:summary is the description when nothing else is, sanitised like it (upstream #5541)', async () => {
    const summary = '<itunes:summary><![CDATA[ <p onclick="x()">Hi <b>you</b></p><script>1</script> ]]></itunes:summary>'
    for (const empty of ['', '<description></description>', '<description><![CDATA[ ]]></description>']) {
      const feed = await feedOf(empty + summary, empty + summary)
      expect(feed.metadata).toMatchObject({ description: '<p>Hi <b>you</b></p>', descriptionPlain: 'Hi you' })
      expect(feed.episodes![0]).toMatchObject({ description: '<p>Hi <b>you</b></p>', descriptionPlain: 'Hi you' })
    }
    const both = await feedOf(`<description>Own</description>${summary}`, `<description>Own</description>${summary}`)
    expect([both.metadata.description, both.episodes![0]!.description, both.episodes![0]!.descriptionPlain]).toEqual(['Own', 'Own', 'Own'])
    const encoded = await feedOf('', `<content:encoded>Full</content:encoded>${summary}`)
    expect([encoded.episodes![0]!.description, encoded.episodes![0]!.descriptionPlain]).toEqual(['Full', ''])
  })

  test('podcast and episode titles are trimmed (upstream #4796)', async () => {
    const feed = await feedOf('<title><![CDATA[ Asian Education Podcast ]]></title>', '<title><![CDATA[ Ep 1 ]]></title>')
    expect([feed.metadata.title, feed.episodes![0]!.title]).toEqual(['Asian Education Podcast', 'Ep 1'])
    expect((await feedOf('', '')).metadata.title).toBeNull()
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

  test('an episode stored with an untrimmed title still matches, also with the strict threshold of quick match (upstream #4796)', async () => {
    const { podcast } = (await parsePodcastRssFeedXml('<rss><channel><item><title> Ep 1 </title><enclosure url="https://a.test/e.mp3"/></item></channel></rss>'))!
    for (const stored of ['Ep 1', ' Ep 1 ']) expect(findMatchingEpisodesInFeed(podcast, stored, 0.1)).toHaveLength(1)
    expect(findMatchingEpisodesInFeed(podcast, '  ', 0.1)).toEqual([])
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
        if (path === '/moved.xml') return Response.redirect('/gzip-latin1.xml', 302)
        if (path === '/gzip-latin1.xml') {
          const xml = PODCAST_FEED_XML.replace('<title>Stub Podcast</title>', '<title>Café</title>')
          return new Response(gzipSync(Buffer.from(xml, 'latin1')), { headers: { 'content-type': 'text/xml; charset=iso-8859-1', 'content-encoding': 'gzip' } })
        }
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

  test('guarded (node http, pinned address): a redirect, a gzip latin1 body and legacy headers', async () => {
    const hooks: SafeFetchHooks = { isBlocked: () => false, lookup: async () => [{ address: '127.0.0.1', family: 4 }] }
    const url = `http://feed.test:${server.port}/moved.xml`
    const feed = await getPodcastFeed(url, cfg(GUARDED), false, hooks)
    expect([feed!.metadata.title, feed!.metadata.feedUrl, feed!.episodes!.length]).toEqual(['Café', url, 3])
    expect([seen!.get('host'), seen!.get('user-agent'), seen!.get('accept-encoding')]).toEqual([`feed.test:${server.port}`, 'audiobookshelf (+https://audiobookshelf.org; like iTMS)', 'gzip, compress, deflate'])
  })

  // CodeQL js/incomplete-url-substring-sanitization: a prefix check also takes www.cbc.ca.example for CBC
  test('only www.cbc.ca over https gets the CBC user agent (issue #3322)', async () => {
    const agents: unknown[] = []
    const request = ((_url: URL, options: http.RequestOptions) => {
      agents.push((options.headers as Record<string, string>)['user-agent'])
      const req = new EventEmitter()
      return Object.assign(req, { end: () => queueMicrotask(() => req.emit('error', new Error('no answer'))) })
    }) as never
    const plain = 'audiobookshelf (+https://audiobookshelf.org; like iTMS)'
    for (const [url, agent] of [
      ['https://www.cbc.ca/podcasting/includes/x.xml', `${plain} - CBC`],
      ['https://www.cbc.ca', `${plain} - CBC`],
      ['https://www.cbc.ca.example/x.xml', plain],
      ['https://www.cbc.ca@feed.example/x.xml', plain],
      ['http://www.cbc.ca/x.xml', plain]
    ] as const) {
      expect(await getPodcastFeed(url, cfg(GUARDED), false, { lookup: async () => [{ address: '8.8.8.8', family: 4 }], request })).toBeNull()
      expect([url, agents.pop()]).toEqual([url, agent])
    }
    expect(await getPodcastFeed('not a url', cfg(GUARDED))).toBeNull()
  })

  test('an SSRF-blocked URL is null, with legacy log line and the filter error', async () => {
    expect(await getPodcastFeed(`http://127.0.0.1:${server.port}/feed.xml`, cfg(GUARDED))).toBeNull()
    const call = errors.mock.calls.find((c) => c[1] === '[podcastUtils] getPodcastFeed Error')!
    expect((call[2] as Error).message).toBe('Call to 127.0.0.1 is blocked.')
  })
})

/** A stand-in for node's http(s).request answering by URL (a missing URL is a 404); records the URLs asked for. */
function fakeClient(answers: Record<string, { status: number; headers?: Record<string, string>; body?: string }>, asked: string[]): typeof http.request {
  return ((url: URL, _options: http.RequestOptions, callback: (res: http.IncomingMessage) => void) => {
    const req = new EventEmitter() as EventEmitter & { end(): void }
    req.end = () => {
      asked.push(String(url))
      const answer = answers[String(url)] ?? { status: 404 }
      const res = Object.assign(new PassThrough(), { statusCode: answer.status, statusMessage: '', headers: answer.headers ?? {} })
      callback(res as never)
      res.end(answer.body ?? '')
    }
    return req
  }) as never
}

// Legacy (P2-R36): the filter's agent serves the first URL's protocol only, so a redirect to the other protocol fails
describe('getPodcastFeed: a guarded redirect that changes protocol', () => {
  const lookup: SafeFetchHooks['lookup'] = async () => [{ address: '8.8.8.8', family: 4 }]
  const feed = { status: 200, headers: { 'content-type': 'application/rss+xml' }, body: PODCAST_FEED_XML }

  test('http to https: the https form of the original URL is requested instead (not the target), logged, and is the answer feedUrl', async () => {
    const asked: string[] = []
    const request = fakeClient({ 'http://pub.test/feed.xml': { status: 301, headers: { location: 'https://cdn.test/other.xml' } }, 'https://pub.test/feed.xml': feed }, asked)
    const result = await getPodcastFeed('http://pub.test/feed.xml', cfg(GUARDED), false, { lookup, request })
    expect(asked).toEqual(['http://pub.test/feed.xml', 'https://pub.test/feed.xml'])
    // the client posts this to POST /podcasts, which stores it as the podcast's feedURL
    expect(result!.metadata.feedUrl).toBe('https://pub.test/feed.xml')
    expect((console.info as Mock<typeof console.info>).mock.calls.some((c) => c.includes('Redirection from http to https detected. Upgrading Request') && c.includes('https://cdn.test/other.xml'))).toBe(true)
  })

  test('https to http: null (legacy 404 on /podcasts/feed), with the error logged; the target is never requested', async () => {
    const asked: string[] = []
    const request = fakeClient({ 'https://pub.test/feed.xml': { status: 302, headers: { location: 'http://pub.test/feed.xml' } }, 'http://pub.test/feed.xml': feed }, asked)
    expect(await getPodcastFeed('https://pub.test/feed.xml', cfg(GUARDED), false, { lookup, request })).toBeNull()
    expect(asked).toEqual(['https://pub.test/feed.xml'])
    const call = errors.mock.calls.find((c) => c[1] === '[podcastUtils] getPodcastFeed Error')!
    expect(call[2]).toBeInstanceOf(ProtocolChangeError)
  })

  test('an upgraded URL that redirects back to http gives null (no loop)', async () => {
    const asked: string[] = []
    const request = fakeClient({ 'http://pub.test/feed.xml': { status: 301, headers: { location: 'https://pub.test/feed.xml' } }, 'https://pub.test/feed.xml': { status: 301, headers: { location: 'http://pub.test/feed.xml' } } }, asked)
    expect(await getPodcastFeed('http://pub.test/feed.xml', cfg(GUARDED), false, { lookup, request })).toBeNull()
    expect(asked).toEqual(['http://pub.test/feed.xml', 'https://pub.test/feed.xml'])
  })
})
