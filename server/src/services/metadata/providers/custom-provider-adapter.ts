import { eq } from 'drizzle-orm'
import type { Db } from '../../../db'
import { customMetadataProviders } from '../../../db/schema'
import { logger } from '../../../lib/logger'
import { sanitize } from '../../../lib/sanitize'
import { httpGet, messageOf, type Fetch, type Raw } from '../http'
import { looseIsNaN } from '../text'

const toStringOrUndefined = (value: unknown) => {
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  if (Array.isArray(value) && value.every((v) => typeof v === 'string' || typeof v === 'number')) return value.join(',')
  return undefined
}

const validateSeriesArray = (series: unknown) => {
  if (!Array.isArray(series) || !series.length) return undefined
  return series
    .map((s: Raw) => {
      if (!s?.series || typeof s.series !== 'string') return undefined
      const _series: { series: string; sequence?: string } = { series: s.series }
      if (s.sequence && (typeof s.sequence === 'string' || typeof s.sequence === 'number')) _series.sequence = String(s.sequence)
      return _series
    })
    .filter((s) => s !== undefined)
}

/** Tags or genres as a comma separated string or an array of strings: trimmed, empties dropped, deduped. */
const validateTagsGenresArray = (tagsGenres: unknown) => {
  if (!tagsGenres || (typeof tagsGenres !== 'string' && !Array.isArray(tagsGenres))) return undefined
  let list: unknown[]
  if (typeof tagsGenres === 'string') list = tagsGenres.split(',')
  else if (!tagsGenres.every((t) => typeof t === 'string')) return undefined
  else list = tagsGenres
  const trimmed = (list as string[]).map((t) => t.trim()).filter(Boolean)
  if (!trimmed.length) return undefined
  return [...new Set(trimmed)]
}

/** Legacy `providers/CustomProviderAdapter.js`. */
export class CustomProviderAdapter {
  readonly #responseTimeout = 10000

  constructor(
    private readonly db: Db,
    private readonly fetch: Fetch
  ) {}

  /** `isbn` is whatever the caller passes: `BookFinder.findCovers` passes its options object there, as legacy does. */
  async search(title: string, author: string, isbn: unknown, providerSlug: string, mediaType: string, timeout: number = this.#responseTimeout): Promise<Raw[]> {
    if (!timeout || isNaN(timeout)) timeout = this.#responseTimeout

    const providerId = providerSlug.split('custom-')[1] ?? ''
    const provider = (await this.db.select().from(customMetadataProviders).where(eq(customMetadataProviders.id, providerId)).limit(1))[0]
    if (!provider) throw new Error('Custom provider not found for the given id')

    const queryObj: Record<string, string> = { mediaType, query: title }
    if (author) queryObj.author = author
    if (isbn) queryObj.isbn = String(isbn)
    const queryString = new URLSearchParams(queryObj).toString()

    const url = `${provider.url}/search?${queryString}`
    logger.debug(`[CustomMetadataProvider] Search url: ${url}`)

    const headers = provider.authHeaderValue ? { Authorization: provider.authHeaderValue } : undefined
    let matches: Raw
    try {
      // Unguarded like legacy (providers/CustomProviderAdapter.js:57): the URL is admin-set; owner decision 1 keeps it off the SSRF filter.
      const data = await httpGet(this.fetch, url, { timeout, headers })
      matches = !data || !Array.isArray(data.matches) ? null : data.matches
    } catch (error) {
      logger.error('[CustomMetadataProvider] Search error', messageOf(error))
      matches = []
    }
    if (!matches) throw new Error('Custom provider returned malformed response')

    return matches.map((match: Raw) => {
      const { title, subtitle, author, narrator, publisher, publishedYear, description, cover, isbn, asin, genres, tags, series, language, duration } = match
      const payload: Record<string, unknown> = {
        title: toStringOrUndefined(title),
        subtitle: toStringOrUndefined(subtitle),
        author: toStringOrUndefined(author),
        narrator: toStringOrUndefined(narrator),
        publisher: toStringOrUndefined(publisher),
        publishedYear: toStringOrUndefined(publishedYear),
        description: description && typeof description === 'string' ? sanitize(description) : undefined,
        cover: toStringOrUndefined(cover),
        isbn: toStringOrUndefined(isbn),
        asin: toStringOrUndefined(asin),
        genres: validateTagsGenresArray(genres),
        tags: validateTagsGenresArray(tags),
        series: validateSeriesArray(series),
        language: toStringOrUndefined(language),
        duration: !looseIsNaN(duration) && duration !== null ? Number(duration) : undefined
      }
      for (const key in payload) if (payload[key] === undefined) delete payload[key]
      return payload
    })
  }
}
