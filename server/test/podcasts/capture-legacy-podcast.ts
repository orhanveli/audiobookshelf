// Captures what server/test/podcasts/*.test.ts compares against, by running legacy's own code (needs `scripts/fetch-legacy.sh && cd legacy && npm ci` first):
//
//   bun server/test/podcasts/capture-legacy-podcast.ts
//
// Writes `server/test/fixtures/podcast-feed.json` (legacy `parsePodcastRssFeedXml` of the stub feed, with and without episode
// metadata, `findMatchingEpisodesInFeed` titles for `EPISODE_SEARCHES`, and `CONTROL_CHAR_FEED_XML` under legacy's sax 1.2.4) and `server/test/fixtures/podcast-opml.json` (legacy
// `opmlGenerator.generate` for `OPML_PODCASTS` and for no podcasts, `parseOPML.parse(OPML_TEXT)`). Never edit them by hand.
import { writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { PODCAST_FEED_XML } from '../../../contract/stubs/podcasts'
import { CONTROL_CHAR_FEED_XML, EPISODE_SEARCHES, OPML_PODCASTS, OPML_TEXT } from './opml-podcasts'

const legacyRequire = createRequire(join(import.meta.dir, '../../../legacy/server/index.js'))
const { parsePodcastRssFeedXml, findMatchingEpisodesInFeed } = legacyRequire('./utils/podcastUtils')
const opmlParser = legacyRequire('./utils/parsers/parseOPML')
const opmlGenerator = legacyRequire('./utils/generators/opmlGenerator')

const OUT = join(import.meta.dir, '../fixtures')
const full = await parsePodcastRssFeedXml(PODCAST_FEED_XML)
const metadataOnly = await parsePodcastRssFeedXml(PODCAST_FEED_XML, true)
const controlChars = await parsePodcastRssFeedXml(CONTROL_CHAR_FEED_XML)
const matches = Object.fromEntries(EPISODE_SEARCHES.map((title) => [title, findMatchingEpisodesInFeed(full.podcast, title).map((m: { episode: { title: string } }) => m.episode.title)]))
writeFileSync(join(OUT, 'podcast-feed.json'), JSON.stringify({ full, metadataOnly, matches, controlChars }, null, 2) + '\n')
writeFileSync(join(OUT, 'podcast-opml.json'), JSON.stringify({ podcasts: opmlGenerator.generate(OPML_PODCASTS), empty: opmlGenerator.generate([]), parsed: opmlParser.parse(OPML_TEXT) }, null, 2) + '\n')
console.log('wrote podcast-feed.json and podcast-opml.json')
