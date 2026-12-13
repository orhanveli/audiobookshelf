import { logger } from '../../../lib/logger'
import { sanitize, stripAllTags } from '../../../lib/sanitize'
import { httpGet, messageOf, withAxiosParams, type Fetch, type Raw } from '../http'

export interface ITunesSearchParams {
  term: string
  country?: string
  media?: string
  entity?: string
  lang?: string
  limit?: number
}

export interface ITunesPodcastSearchResult {
  id: unknown
  artistId: unknown
  title: unknown
  artistName: unknown
  description: string
  descriptionPlain: string
  releaseDate: unknown
  genres: unknown
  cover: string | null
  trackCount: unknown
  feedUrl: unknown
  pageUrl: unknown
  explicit: boolean
}

/** Split a list of authors on commas. A piece with no space is a credential and is glued onto the previous name. */
function parseAuthorPieces(text: string): string[] {
  const authors: string[] = []
  for (const piece of (text || '').split(',')) {
    const name = piece.trim()
    if (!name) continue
    if (!name.includes(' ') && authors.length) authors[authors.length - 1] = `${authors[authors.length - 1]} ${name}`
    else authors.push(name)
  }
  return authors
}

const stripCommasFromName = (name: string) => (name || '').replace(/,/g, '').replace(/\s+/g, ' ').trim()

/**
 * Apple lists authors as "Name1, Name2 & Name3", but a comma can also sit inside one name ("Rick Hanson, PhD"). A piece with
 * no space is a credential glued onto the previous name; the text after the last " & " is one author, its commas removed
 * (legacy issues #1022, #2661).
 */
function cleanAuthor(artistName: Raw): string {
  const raw = (artistName || '').trim()
  if (!raw) return ''
  const lastAmpIndex = raw.lastIndexOf(' & ')
  if (lastAmpIndex === -1) return stripCommasFromName(raw)
  const authors = parseAuthorPieces(raw.slice(0, lastAmpIndex))
  const lastAuthor = stripCommasFromName(raw.slice(lastAmpIndex + 3))
  if (lastAuthor) authors.push(lastAuthor)
  return authors.join(', ')
}

/** Legacy `providers/iTunes.js`. */
export class ITunes {
  readonly #responseTimeout = 10000

  constructor(private readonly fetch: Fetch) {}

  /** https://developer.apple.com/library/archive/documentation/AudioVideo/Conceptual/iTuneSearchAPI/Searching.html */
  async search(options: ITunesSearchParams, timeout: number = this.#responseTimeout): Promise<Raw[]> {
    if (!options.term) {
      logger.error('[iTunes] Invalid search options - no term')
      return []
    }
    if (!timeout || isNaN(timeout)) timeout = this.#responseTimeout

    const { term, media, entity, lang, limit, country } = options
    const url = withAxiosParams('https://itunes.apple.com/search', { term, media, entity, lang, limit, country })
    try {
      // Plain fetch: legacy's call to this fixed public host is unguarded (providers/iTunes.js:106).
      const data = await httpGet(this.fetch, url, { timeout })
      return data.results || []
    } catch (error) {
      logger.error(`[iTunes] search request error`, messageOf(error))
      return []
    }
  }

  /**
   * Target size 600 or larger. Example: `https://is1-ssl.mzstatic.com/image/thumb/.../9781598874983_cover.jpg/100x100bb.jpg`;
   * `100x100bb` can be replaced by other values (bendodson/itunes-artwork-finder).
   */
  getCoverArtwork(data: Raw): string | null {
    if (data.artworkUrl600) return data.artworkUrl600
    // Should already be sorted from small to large
    const artworkSizes = Object.keys(data)
      .filter((key) => key.startsWith('artworkUrl'))
      .map((key) => ({ url: data[key], size: Number(key.replace('artworkUrl', '')) }))
    if (!artworkSizes.length) return null

    // Return next biggest size > 600
    const nextBestSize = artworkSizes.find((size) => size.size > 600)
    if (nextBestSize) return nextBestSize.url

    // Square cover replace with 600x600bb
    const squareArtwork = artworkSizes.find((size) => size.url.includes(`${size.size}x${size.size}bb`))
    if (squareArtwork) return squareArtwork.url.replace(`${squareArtwork.size}x${squareArtwork.size}bb`, '600x600bb')

    // Last resort just return biggest size
    return artworkSizes[artworkSizes.length - 1]!.url
  }

  cleanAudiobook(data: Raw): Raw {
    return {
      id: data.collectionId,
      artistId: data.artistId,
      title: data.collectionName,
      author: cleanAuthor(data.artistName),
      description: data.description || null,
      publishedYear: data.releaseDate ? data.releaseDate.split('-')[0] : null,
      genres: data.primaryGenreName ? [data.primaryGenreName] : null,
      cover: this.getCoverArtwork(data)
    }
  }

  async searchAudiobooks(term: string, timeout: number = this.#responseTimeout): Promise<Raw[]> {
    const results = await this.search({ term, entity: 'audiobook', media: 'audiobook' }, timeout)
    return results.map((r) => this.cleanAudiobook(r))
  }

  cleanPodcast(data: Raw): ITunesPodcastSearchResult {
    return {
      id: data.collectionId,
      artistId: data.artistId || null,
      title: data.collectionName,
      artistName: data.artistName,
      description: sanitize(data.description || ''),
      descriptionPlain: stripAllTags(data.description || ''),
      releaseDate: data.releaseDate,
      genres: data.genres || [],
      cover: this.getCoverArtwork(data),
      trackCount: data.trackCount,
      feedUrl: data.feedUrl,
      pageUrl: data.collectionViewUrl,
      explicit: data.trackExplicitness === 'explicit'
    }
  }

  async searchPodcasts(term: string, options: { country?: string } = {}, timeout: number = this.#responseTimeout): Promise<ITunesPodcastSearchResult[]> {
    const results = await this.search({ term, entity: 'podcast', media: 'podcast', ...options }, timeout)
    return results.map((r) => this.cleanPodcast(r))
  }
}
