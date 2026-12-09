import type { FeedEpisodeRow, FeedRow } from '../db/schema'
import { buildRssXml, type RssItem, type XmlElement } from '../lib/rss'

/** Legacy `FeedEpisode.getRSSData` (`models/FeedEpisode.js`). */
function feedEpisodeRssData(episode: FeedEpisodeRow, hostPrefix: string): RssItem {
  const customElements: XmlElement[] = [
    { 'itunes:author': episode.author || null },
    { 'itunes:duration': Math.round(Number(episode.duration)) },
    { 'itunes:explicit': !!episode.explicit },
    { 'itunes:episodeType': episode.episodeType || null },
    { 'itunes:season': episode.season || null },
    { 'itunes:episode': episode.episode || null }
  ].filter((element) => Object.values(element)[0] !== null)
  if (episode.description) customElements.push({ 'itunes:summary': { _cdata: episode.description } })

  return {
    title: episode.title,
    description: episode.description || '',
    url: `${hostPrefix}${episode.siteURL}`,
    guid: `${hostPrefix}${episode.enclosureURL}`,
    author: episode.author,
    date: episode.pubDate,
    enclosure: { url: `${hostPrefix}${episode.enclosureURL}`, type: episode.enclosureType, size: episode.enclosureSize },
    custom_elements: customElements
  }
}

/**
 * Legacy `Feed.buildXml(hostPrefix)` (`models/Feed.js:575-631`). `now` is the `lastBuildDate`, which legacy's `rss` takes from
 * `new Date()` (`libs/rss/index.js:46`).
 */
export function buildFeedXml(feed: FeedRow & { feedEpisodes: FeedEpisodeRow[] }, hostPrefix: string, now: Date): string {
  const customElements: XmlElement[] = [
    { language: feed.language || 'en' },
    { author: feed.author || 'advplyr' },
    { 'itunes:author': feed.author || 'advplyr' },
    { 'itunes:type': feed.podcastType || 'serial' },
    { 'itunes:image': { _attr: { href: `${hostPrefix}${feed.imageURL}` } } },
    { 'itunes:explicit': !!feed.explicit }
  ]
  if (feed.description) customElements.push({ 'itunes:summary': { _cdata: feed.description } })

  const itunesOwnersData: XmlElement[] = []
  if (feed.ownerName || feed.author) itunesOwnersData.push({ 'itunes:name': feed.ownerName || feed.author })
  if (feed.ownerEmail) itunesOwnersData.push({ 'itunes:email': feed.ownerEmail })
  if (itunesOwnersData.length) customElements.push({ 'itunes:owner': itunesOwnersData })

  if (feed.preventIndexing) customElements.push({ 'itunes:block': 'yes' }, { 'googleplay:block': 'yes' })

  return buildRssXml(
    {
      title: feed.title,
      description: feed.description || '',
      generator: 'Audiobookshelf',
      feed_url: `${hostPrefix}${feed.feedURL}`,
      site_url: `${hostPrefix}${feed.siteURL}`,
      image_url: `${hostPrefix}${feed.imageURL}`,
      custom_namespaces: {
        itunes: 'http://www.itunes.com/dtds/podcast-1.0.dtd',
        podcast: 'https://podcastindex.org/namespace/1.0',
        googleplay: 'http://www.google.com/schemas/play-podcasts/1.0'
      },
      custom_elements: customElements
    },
    feed.feedEpisodes.map((episode) => feedEpisodeRssData(episode, hostPrefix)),
    now
  )
}
