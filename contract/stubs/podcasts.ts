import { readFileSync } from 'node:fs'
import path from 'node:path'

/**
 * The podcast RSS feed the stub serves at `/podcasts/feed.xml`. It covers what legacy's `parsePodcastRssFeedXml` reads:
 * `itunes:duration` as `HH:MM:SS`, `MM:SS` and seconds, HTML descriptions that get sanitized (and one without CDATA, which legacy
 * stringifies), `content:encoded`, `enclosure` and the `media:content` fallback, an item without either (dropped), guids with and
 * without attributes, `psc:chapters`, `podcast:chapters`, nested `itunes:category`, `itunes:image` and `atom:link`.
 * `server/test/podcasts/podcast-feed.test.ts` parses it and compares with legacy's output (`server/test/fixtures/podcast-feed.json`).
 */
export const PODCAST_FEED_XML = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:podcast="https://podcastindex.org/namespace/1.0" xmlns:psc="http://podlove.org/simple-chapters" xmlns:media="http://search.yahoo.com/mrss/">
  <channel>
    <title>Stub Podcast</title>
    <link>https://example.com/stub</link>
    <language>en-us</language>
    <itunes:author>Stub Author</itunes:author>
    <itunes:explicit>false</itunes:explicit>
    <itunes:type>episodic</itunes:type>
    <pubDate>Mon, 02 Dec 2024 10:00:00 GMT</pubDate>
    <atom:link href="https://example.com/stub/feed.xml" rel="self" type="application/rss+xml"/>
    <description><![CDATA[<p>A <b>stub</b> feed &amp; more.</p><script>alert(1)</script><img src="x.png">]]></description>
    <itunes:image href="https://example.com/stub/cover.jpg"/>
    <itunes:category text="Arts"><itunes:category text="Books"/></itunes:category>
    <itunes:category text="Fiction"/>
    <itunes:category/>
    <item>
      <title>Episode One: The Beginning</title>
      <itunes:episodeType>full</itunes:episodeType>
      <itunes:season>1</itunes:season>
      <itunes:episode>1</itunes:episode>
      <itunes:author>Stub Author</itunes:author>
      <itunes:duration>01:02:03</itunes:duration>
      <itunes:explicit>no</itunes:explicit>
      <itunes:subtitle><![CDATA[ <i>First</i> one ]]></itunes:subtitle>
      <pubDate>Mon, 02 Dec 2024 10:00:00 GMT</pubDate>
      <guid isPermaLink="false">stub-episode-1</guid>
      <description>Plain description of episode one</description>
      <content:encoded><![CDATA[ <p>Full <a href="https://example.com" onclick="evil()">notes</a></p><iframe src="x"></iframe> ]]></content:encoded>
      <enclosure url=" https://example.com/stub/episode-1.mp3 " length="1234" type="audio/mpeg"/>
      <podcast:chapters url="https://example.com/stub/episode-1-chapters.json"/>
      <psc:chapters version="1.2">
        <psc:chapter start="00:00:00" title="Intro"/>
        <psc:chapter start="00:10:00.5" title="Middle"/>
        <psc:chapter start="00:50:00" title="End"/>
      </psc:chapters>
    </item>
    <item>
      <title>Episode Two</title>
      <itunes:episodeType>bonus</itunes:episodeType>
      <itunes:duration>45:30</itunes:duration>
      <pubDate>Tue, 03 Dec 2024 10:00:00 GMT</pubDate>
      <guid>stub-episode-2</guid>
      <description><![CDATA[<p>Second <b>episode</b><script>bad()</script></p>]]></description>
      <enclosure url="https://example.com/stub/episode-2.mp3" type="audio/mpeg" length="5678"/>
      <psc:chapters version="1.2">
        <psc:chapter start="00:00:00" title="Only"/>
        <psc:chapter title="No start"/>
      </psc:chapters>
    </item>
    <item>
      <title>Episode Three &amp; Friends</title>
      <itunes:duration>1800</itunes:duration>
      <pubDate>not a date</pubDate>
      <description>Unwrapped <b>html</b> description</description>
      <media:content url="https://example.com/stub/episode-3.mp4" type="video/mp4"/>
      <media:content url="https://example.com/stub/episode-3.m4a" type="audio/x-m4a" fileSize="999"/>
    </item>
    <item>
      <title>Episode Without Audio</title>
      <description>Dropped: no enclosure</description>
    </item>
  </channel>
</rss>
`

// Remote cover for `POST /api/podcasts` with `media.metadata.imageUrl` (CoverManager.downloadCoverFromUrlNew).
const coverJpg = readFileSync(path.resolve(import.meta.dir, '../fixtures/media/books/Author Two/Book Solo/cover.jpg'))
// Episode audio for the downloads that succeed (contract/sockets/podcasts.ts, contract/cases/p3-podcasts-downloads.ts).
const episodeMp3 = readFileSync(path.resolve(import.meta.dir, '../fixtures/media/podcasts/Fixture Podcast/ep1.mp3'))

export const routes = {
  'GET /podcasts/feed.xml': () => new Response(PODCAST_FEED_XML, { headers: { 'content-type': 'application/rss+xml; charset=utf-8' } }),
  // The same feed with its enclosures on the stub (no route there: 404), for checknew, whose queued downloads must not leave the stub.
  'GET /podcasts/local-feed.xml': (req: Request) => new Response(PODCAST_FEED_XML.replaceAll('https://example.com/stub/', new URL('/podcasts/missing/', req.url).href), { headers: { 'content-type': 'application/rss+xml; charset=utf-8' } }),
  // The same feed with its cover on the stub, for an OPML import (contract/sockets/podcasts.ts).
  'GET /podcasts/cover-feed.xml': (req: Request) => new Response(PODCAST_FEED_XML.replace('https://example.com/stub/cover.jpg', new URL('/podcasts/cover.jpg', req.url).href), { headers: { 'content-type': 'application/rss+xml; charset=utf-8' } }),
  // A body that is not RSS: legacy parses it, finds no `rss` root and answers 404.
  'GET /podcasts/not-rss.xml': () => new Response('<html><body>Not a feed</body></html>', { headers: { 'content-type': 'text/html' } }),
  // A failed feed request: axios rejects any non-2xx status.
  'GET /podcasts/error.xml': () => new Response('boom', { status: 500 }),
  'GET /podcasts/cover.jpg': () => new Response(coverJpg, { headers: { 'content-type': 'image/jpeg' } }),
  'GET /podcasts/episode.mp3': () => new Response(episodeMp3, { headers: { 'content-type': 'audio/mpeg' } }),
  // Keeps a download running long enough to queue another one and clear the queue (contract/sockets/podcasts.ts).
  'GET /podcasts/slow-episode.mp3': async () => {
    await Bun.sleep(1500)
    return new Response(episodeMp3, { headers: { 'content-type': 'audio/mpeg' } })
  }
}
