import { PODCAST_FEED_XML } from '../../../contract/stubs/podcasts'

/** The podcast rows `GET /libraries/:id/opml` selects (legacy `getOPMLFile` attributes), as both OPML generators get them. */
export const OPML_PODCASTS = [
  { id: 'p1', feedURL: 'https://example.com/a.xml?x=1&y=2', title: 'Tom & Jerry <Live> "Quoted" \'single\'', description: '<p>Desc & more</p>', itunesPageURL: 'https://example.com/page', language: 'en' },
  // No feed URL: left out of the OPML
  { id: 'p2', feedURL: null, title: 'No Feed', description: null, itunesPageURL: null, language: null },
  { id: 'p3', feedURL: 'https://example.com/b.xml', title: 'Plain', description: null, itunesPageURL: null, language: null },
  { id: 'p4', feedURL: 'https://example.com/c.xml', title: null, description: '', itunesPageURL: null, language: 'de\u0001' }
]

/** Three feeds, two of them in nested outlines, plus outlines legacy skips (not `rss`, no `xmlUrl`). */
export const OPML_TEXT = `<?xml version="1.0" encoding="UTF-8"?>
<opml version="2.0">
  <head><title>Subscriptions</title></head>
  <body>
    <outline type="rss" text="Top Level" xmlUrl="https://example.com/top.xml"/>
    <outline text="Category">
      <outline type="rss" title="Nested Title" text="Nested Text" xmlUrl="https://example.com/nested.xml" htmlUrl="https://example.com"/>
      <outline text="Deeper">
        <outline type="rss" xmlUrl="https://example.com/deep.xml?a=1&amp;b=2"/>
        <outline type="rss" text="No url"/>
        <outline type="link" text="Not rss" xmlUrl="https://example.com/link.xml"/>
      </outline>
    </outline>
  </body>
</opml>`

/**
 * The stub feed with numeric character references sax 1.6.1 rejects ("Invalid character entity") and legacy's sax 1.2.4 parses
 * (P2-R37 pins 1.2.4): C0 controls, noncharacters and lone surrogates.
 */
export const CONTROL_CHAR_FEED_XML = PODCAST_FEED_XML.replace('<title>Stub Podcast</title>', '<title>Stub&#x8; Podcast</title>').replace('<title>Episode One: The Beginning</title>', '<title>Episode One&#1;: The &#xFFFE;&#xFFFF;Beginning&#xD800;&#xDFFF;</title>')

/** Titles `findMatchingEpisodesInFeed` is asked for, on the stub feed. */
export const EPISODE_SEARCHES = ['Episode One', 'episod tw', 'friends', 'first', 'Épisode Three', 'zzzz qqqq']
