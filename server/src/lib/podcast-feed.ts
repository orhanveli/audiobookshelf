// Legacy `utils/podcastUtils.js`: RSS feed fetch (`getPodcastFeed`), parse (`parsePodcastRssFeedXml`) and episode search
// (`findMatchingEpisodesInFeed`, legacy's vendored Fuse.js). Key order and values follow legacy exactly: the JSON reaches clients.
import { parseString } from 'xml2js'
import type { AppConfig } from '../config'
import Fuse from './fuse.cjs'
import { logger } from './logger'
import { ProtocolChangeError, safeFetch, type SafeFetchHooks } from './safe-fetch'
import { sanitize, stripAllTags } from './sanitize'

/** A node of xml2js' default output: child elements as arrays, attributes under `$`, text under `_`. */
export type XmlNode = Record<string, any>

export interface RssPodcastChapter {
  id: number
  title: string
  start: number
  end: number
}

/** Legacy `@typedef RssPodcastEpisode`. Values xml2js could not reduce to a string keep their parsed shape, as in legacy. */
export interface RssPodcastEpisode {
  title: string
  subtitle: string
  description: string
  descriptionPlain: string
  pubDate: string
  episodeType: string
  season: string
  episode: string
  author: string
  duration: string
  durationSeconds: number | null
  explicit: string
  publishedAt: number | null
  enclosure: { url: string; type?: string; length?: string; [attribute: string]: string | undefined }
  guid: string | null
  chaptersUrl: string | null
  chaptersType: string | null
  chapters: RssPodcastChapter[]
}

/** Legacy `@typedef RssPodcastMetadata`. */
export interface RssPodcastMetadata {
  image: string | null
  categories: string[]
  feedUrl: string | null
  description: string | null
  descriptionPlain: string | null
  type: string | null
  title: string | null
  language: string | null
  explicit: string | null
  author: string | null
  pubDate: string | null
  link: string | null
}

/** Legacy `@typedef RssPodcast`: `episodes`, or `numEpisodes` when episode metadata is excluded. */
export interface PodcastFeed {
  metadata: RssPodcastMetadata
  episodes?: RssPodcastEpisode[]
  numEpisodes?: number
}

/** Legacy `utils/index.js` `timestampToSeconds`: `SS`, `MM:SS` or `HH:MM:SS` (fractions allowed), else null. */
export function timestampToSeconds(timestamp: unknown): number | null {
  if (typeof timestamp !== 'string') return null
  const parts = timestamp.split(':').map(Number)
  if (parts.some(isNaN)) return null
  if (parts.length === 1) return parts[0]!
  if (parts.length === 2) return parts[0]! * 60 + parts[1]!
  if (parts.length === 3) return parts[0]! * 3600 + parts[1]! * 60 + parts[2]!
  return null
}

/** Legacy `utils/index.js` `xmlToJSON`: xml2js with its defaults; a parse error is logged and gives null. */
export function xmlToJSON(xml: string): Promise<XmlNode | null> {
  return new Promise((resolve) => {
    parseString(xml, (err: Error | null, results: XmlNode) => {
      if (err) {
        logger.error(`[xmlToJSON] Error`, err)
        resolve(null)
      } else {
        resolve(results)
      }
    })
  })
}

function extractFirstArrayItem(json: XmlNode, key: string): any {
  if (!json[key]?.length) return null
  return json[key][0]
}

function extractStringOrStringify(json: XmlNode): string {
  try {
    if (typeof json[Object.keys(json)[0]!]?.[0] === 'string') return json[Object.keys(json)[0]!][0]
    // Handles case where html was included without being wrapped in CDATA
    return JSON.stringify(json)
  } catch {
    return ''
  }
}

function extractFirstArrayItemString(json: XmlNode, key: string): string {
  const item = extractFirstArrayItem(json, key)
  if (!item) return ''
  if (typeof item === 'object') {
    if (item?.['_'] && typeof item['_'] === 'string') return item['_']
    return extractStringOrStringify(item)
  }
  return typeof item === 'string' ? item : ''
}

function extractImage(channel: XmlNode): string | null {
  // `channel.image` is an array, so `channel.image.url` is always undefined: legacy only ever reads `itunes:image`.
  if (!channel.image || !channel.image.url || !channel.image.url.length) {
    if (!channel['itunes:image'] || !channel['itunes:image'].length || !channel['itunes:image'][0]['$']) return null
    return channel['itunes:image'][0]['$'].href || null
  }
  return channel.image.url[0] || null
}

function extractCategories(channel: XmlNode): string[] {
  if (!channel['itunes:category'] || !channel['itunes:category'].length) return []
  let cleanedCats: string[] = []
  channel['itunes:category'].forEach((cat: XmlNode) => {
    if (!cat['$'] || !cat['$'].text) return
    const cattext = cat['$'].text
    if (cat['itunes:category']) {
      const subcats = extractCategories(cat)
      if (subcats.length) cleanedCats = cleanedCats.concat(subcats.map((subcat) => `${cattext}:${subcat}`))
      else cleanedCats.push(cattext)
    } else {
      cleanedCats.push(cattext)
    }
  })
  return cleanedCats
}

function extractPodcastMetadata(channel: XmlNode): RssPodcastMetadata {
  const metadata: XmlNode = {
    image: extractImage(channel),
    categories: extractCategories(channel),
    feedUrl: null,
    description: null,
    descriptionPlain: null,
    type: null
  }

  if (channel['itunes:new-feed-url']) {
    metadata.feedUrl = extractFirstArrayItem(channel, 'itunes:new-feed-url')
  } else if (channel['atom:link'] && channel['atom:link'].length && channel['atom:link'][0]['$']) {
    metadata.feedUrl = channel['atom:link'][0]['$'].href || null
  }

  if (channel['description'] || channel['itunes:summary']) {
    // Not in legacy: some feeds have no description but a summary (upstream #5541)
    const rawDescription = extractFirstArrayItemString(channel, 'description').trim() || extractFirstArrayItemString(channel, 'itunes:summary')
    metadata.description = sanitize(rawDescription.trim())
    metadata.descriptionPlain = stripAllTags(rawDescription.trim())
  }

  for (const key of ['title', 'language', 'itunes:explicit', 'itunes:author', 'pubDate', 'link', 'itunes:type']) {
    let value = extractFirstArrayItem(channel, key)
    if (value?.['_']) value = value['_']
    if (key === 'title' && typeof value === 'string') value = value.trim() // not in legacy (upstream #4796)
    metadata[key.split(':').pop()!] = value
  }
  return metadata as RssPodcastMetadata
}

function extractEpisodeData(item: XmlNode): XmlNode | null {
  // Episode must have url
  let enclosure: XmlNode
  if (item.enclosure?.[0]?.['$']?.url) {
    enclosure = item.enclosure[0]['$']
  } else if (item['media:content']?.find((c: XmlNode) => c?.['$']?.url && (c?.['$']?.type ?? '').startsWith('audio'))) {
    enclosure = item['media:content'].find((c: XmlNode) => (c['$']?.type ?? '').startsWith('audio'))['$']
  } else {
    logger.error(`[podcastUtils] Invalid podcast episode data`)
    return null
  }

  const episode: XmlNode = { enclosure }
  episode.enclosure.url = episode.enclosure.url.trim()

  // Full description with html
  if (item['content:encoded']) {
    const rawDescription = (extractFirstArrayItemString(item, 'content:encoded') || '').trim()
    episode.description = sanitize(rawDescription)
  }

  if (item['podcast:chapters']?.[0]?.['$']?.url) {
    episode.chaptersUrl = item['podcast:chapters'][0]['$'].url
    episode.chaptersType = item['podcast:chapters'][0]['$'].type || 'application/json'
  }

  // Supposed to be the plaintext description but not always followed
  if (item['description']) {
    const rawDescription = extractFirstArrayItemString(item, 'description')
    if (!episode.description) episode.description = sanitize(rawDescription.trim())
    episode.descriptionPlain = stripAllTags(rawDescription.trim())
  }

  // Not in legacy: some feeds have neither, but a summary (upstream #5541)
  if (!episode.description && !episode.descriptionPlain && item['itunes:summary']) {
    const rawDescription = extractFirstArrayItemString(item, 'itunes:summary').trim()
    episode.description = sanitize(rawDescription)
    episode.descriptionPlain = stripAllTags(rawDescription)
  }

  if (item['pubDate']) {
    const pubDate = extractFirstArrayItem(item, 'pubDate')
    if (typeof pubDate === 'string') episode.pubDate = pubDate
    else if (typeof pubDate?._ === 'string') episode.pubDate = pubDate._
    else logger.error(`[podcastUtils] Invalid pubDate ${item['pubDate']} for ${episode.enclosure.url}`)
  }

  if (item['guid']) {
    const guidItem = extractFirstArrayItem(item, 'guid')
    if (typeof guidItem === 'string') episode.guid = guidItem
    else if (typeof guidItem?._ === 'string') episode.guid = guidItem._
    else logger.error(`[podcastUtils] Invalid guid for ${episode.enclosure.url}`, item['guid'])
  }

  for (const key of ['title', 'itunes:episodeType', 'itunes:season', 'itunes:episode', 'itunes:author', 'itunes:duration', 'itunes:explicit', 'itunes:subtitle']) {
    episode[key.split(':').pop()!] = extractFirstArrayItemString(item, key)
  }

  episode.title = episode.title.trim() // not in legacy (upstream #4796)
  if (episode.subtitle) episode.subtitle = sanitize(episode.subtitle.trim())

  episode.durationSeconds = episode.duration ? timestampToSeconds(episode.duration) : null

  if (item['psc:chapters']?.[0]?.['psc:chapter']?.length && episode.durationSeconds) {
    const cleanedChapters = item['psc:chapters'][0]['psc:chapter'].map((chapter: XmlNode, index: number) => {
      if (!chapter['$']?.title || !chapter['$']?.start || typeof chapter['$']?.start !== 'string' || typeof chapter['$']?.title !== 'string') return null
      const start = timestampToSeconds(chapter['$'].start)
      if (start === null) return null
      return { id: index, title: chapter['$'].title, start }
    }) as Array<{ id: number; title: string; start: number } | null>

    if (cleanedChapters.some((chapter) => !chapter)) {
      logger.warn(`[podcastUtils] Invalid chapter data for ${episode.enclosure.url}`)
    } else {
      episode.chapters = cleanedChapters.map((chapter, index) => {
        const nextChapter = cleanedChapters[index + 1]
        return { id: chapter!.id, title: chapter!.title, start: chapter!.start, end: nextChapter ? nextChapter.start : episode.durationSeconds }
      })
    }
  }

  return episode
}

function cleanEpisodeData(data: XmlNode): RssPodcastEpisode {
  const pubJsDate = data.pubDate ? new Date(data.pubDate) : null
  const publishedAt = pubJsDate && !isNaN(pubJsDate.valueOf()) ? pubJsDate.valueOf() : null
  return {
    title: data.title,
    subtitle: data.subtitle || '',
    description: data.description || '',
    descriptionPlain: data.descriptionPlain || '',
    pubDate: data.pubDate || '',
    episodeType: data.episodeType || '',
    season: data.season || '',
    episode: data.episode || '',
    author: data.author || '',
    duration: data.duration || '',
    durationSeconds: data.durationSeconds || null,
    explicit: data.explicit || '',
    publishedAt,
    enclosure: data.enclosure,
    guid: data.guid || null,
    chaptersUrl: data.chaptersUrl || null,
    chaptersType: data.chaptersType || null,
    chapters: data.chapters || []
  }
}

function cleanPodcastJson(rssJson: XmlNode, excludeEpisodeMetadata: boolean): PodcastFeed | null {
  if (!rssJson.channel?.length) {
    logger.error(`[podcastUtil] Invalid podcast no channel object`)
    return null
  }
  const channel = rssJson.channel[0]
  if (!channel.item?.length) {
    logger.error(`[podcastUtil] Invalid podcast no episodes`)
    return null
  }
  const podcast: PodcastFeed = { metadata: extractPodcastMetadata(channel) }
  if (!excludeEpisodeMetadata) {
    podcast.episodes = (channel.item as XmlNode[]).flatMap((item) => {
      const extracted = extractEpisodeData(item)
      return extracted ? [cleanEpisodeData(extracted)] : []
    })
  } else {
    podcast.numEpisodes = channel.item.length
  }
  return podcast
}

/** Every `&` outside CDATA that does not start one of XML's own references becomes `&amp;`. An unclosed CDATA runs to the end, so the scan stays linear. */
const escapeBareAmpersands = (xml: string) => xml.replace(/<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);)/gi, (match) => (match === '&' ? '&amp;' : match))

/** Legacy `parsePodcastRssFeedXml(xml, excludeEpisodeMetadata)` (the `includeRaw` variant has no caller here). A feed that does not parse gets a second try with bare `&` escaped (upstream #4803). */
export async function parsePodcastRssFeedXml(xml: string, excludeEpisodeMetadata = false): Promise<{ podcast: PodcastFeed } | null> {
  if (!xml) return null
  let json = await xmlToJSON(xml)
  if (!json) {
    const escaped = escapeBareAmpersands(xml)
    if (escaped !== xml) {
      logger.warn('[podcastUtils] Parsing the feed again with its unescaped "&" escaped')
      json = await xmlToJSON(escaped)
    }
  }
  if (!json?.rss) {
    logger.error('[podcastUtils] Invalid XML or RSS feed')
    return null
  }
  const podcast = cleanPodcastJson(json.rss, excludeEpisodeMetadata)
  if (!podcast) return null
  return { podcast }
}

/**
 * Legacy `getPodcastFeed(feedUrl, excludeEpisodeMetadata)`: the feed through the SSRF guard (`safeFetch`, timeout
 * `PODCAST_DOWNLOAD_TIMEOUT`), parsed, with `metadata.feedUrl` set to the URL asked for (it may be a private feed). Any failure
 * (blocked address, network error, a status outside 2xx as axios rejects it, a body that is not RSS) is logged and gives null.
 * With the filter on, a redirect that changes protocol fails as legacy's agent does: from an `http://` feed to https the `https://`
 * form of the original URL is requested instead (and becomes `feedUrl`), any other change gives null. Callers pass `deps.config`.
 */
export async function getPodcastFeed(feedUrl: string, cfg: Pick<AppConfig, 'ssrf' | 'podcastDownloadTimeout'>, excludeEpisodeMetadata = false, hooks: SafeFetchHooks = {}): Promise<PodcastFeed | null> {
  logger.debug(`[podcastUtils] getPodcastFeed for "${feedUrl}"`)

  let userAgent = 'audiobookshelf (+https://audiobookshelf.org; like iTMS)'
  // Workaround for CBC RSS feeds rejecting our user agent string
  // See: https://github.com/advplyr/audiobookshelf/issues/3322
  if (URL.parse(feedUrl)?.origin === 'https://www.cbc.ca') userAgent = 'audiobookshelf (+https://audiobookshelf.org; like iTMS) - CBC'

  try {
    const response = await safeFetch(
      feedUrl,
      {
        timeoutMs: cfg.podcastDownloadTimeout,
        headers: { Accept: 'application/rss+xml, application/xhtml+xml, application/xml, */*;q=0.8', 'Accept-Encoding': 'gzip, compress, deflate', 'User-Agent': userAgent },
        stopOnProtocolChange: true
      },
      cfg.ssrf,
      hooks
    )
    const bytes = Buffer.from(await response.arrayBuffer())
    // axios' default `validateStatus`
    if (response.status < 200 || response.status >= 300) throw new Error(`Request failed with status code ${response.status}`)

    // Adding support for ios-8859-1 encoded RSS feeds.
    //  See: https://github.com/advplyr/audiobookshelf/issues/1489
    const contentType = response.headers.get('content-type') || '' // e.g. text/xml; charset=iso-8859-1
    const data = contentType.toLowerCase().includes('iso-8859-1') ? bytes.toString('latin1') : bytes.toString()
    if (!data) {
      logger.error(`[podcastUtils] getPodcastFeed: Invalid podcast feed request response (${feedUrl})`)
      return null
    }
    logger.debug(`[podcastUtils] getPodcastFeed for "${feedUrl}" success - parsing xml`)
    const payload = await parsePodcastRssFeedXml(data, excludeEpisodeMetadata)
    if (!payload) return null

    // RSS feed may be a private RSS feed
    payload.podcast.metadata.feedUrl = feedUrl
    return payload.podcast
  } catch (error) {
    // Check for failures due to redirecting from http to https. If original url was http, upgrade to https and try again
    if (error instanceof ProtocolChangeError && feedUrl.startsWith('http://') && error.target.protocol === 'https:') {
      logger.info('Redirection from http to https detected. Upgrading Request', error.target.href)
      return getPodcastFeed(feedUrl.replace('http://', 'https://'), cfg, excludeEpisodeMetadata, hooks)
    }
    logger.error('[podcastUtils] getPodcastFeed Error', error)
    return null
  }
}

/**
 * Legacy `findMatchingEpisodesInFeed(feed, searchTitle, threshold = 0.4)`: the feed's episodes ordered by closest match (title
 * weighted 0.7, subtitle 0.3, diacritics ignored), or null for a feed without episodes. The search is trimmed as the feed's titles
 * are: episodes stored before that may have spaces around theirs.
 */
export function findMatchingEpisodesInFeed(feed: PodcastFeed | null | undefined, searchTitle: string, threshold = 0.4): Array<{ episode: RssPodcastEpisode }> | null {
  if (!feed?.episodes) return null
  const fuse = new Fuse(feed.episodes, {
    ignoreDiacritics: true,
    threshold,
    keys: [
      { name: 'title', weight: 0.7 }, // prefer match in title
      { name: 'subtitle', weight: 0.3 }
    ]
  })
  return fuse.search(searchTitle.trim()).map((match) => ({ episode: match.item }))
}
