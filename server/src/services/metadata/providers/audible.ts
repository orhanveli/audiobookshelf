import { logger } from '../../../lib/logger'
import { httpGet, messageOf, type Fetch, type Raw } from '../http'
import { isValidASIN } from '../text'

/** Legacy `providers/Audible.js`. */
export class Audible {
  readonly #responseTimeout = 10000
  readonly regionMap: Record<string, string> = {
    us: '.com',
    ca: '.ca',
    uk: '.co.uk',
    au: '.com.au',
    fr: '.fr',
    de: '.de',
    jp: '.co.jp',
    it: '.it',
    in: '.in',
    es: '.es'
  }

  constructor(private readonly fetch: Fetch) {}

  /** Audible sometimes sends sequences like "Book 1" or "2, Dramatized Adaptation" (legacy issues #2380, #1339). */
  cleanSeriesSequence(seriesName: string, sequence: string): string {
    if (!sequence) return ''
    // match any number with optional decimal (e.g, 1 or 1.5 or .5)
    const numberFound = sequence.match(/\.\d+|\d+(?:\.\d+)?/)
    const updatedSequence = numberFound ? numberFound[0] : sequence
    if (sequence !== updatedSequence) {
      logger.debug(`[Audible] Series "${seriesName}" sequence was cleaned from "${sequence}" to "${updatedSequence}"`)
    }
    return updatedSequence
  }

  cleanResult(item: Raw): Raw {
    const { title, subtitle, asin, authors, narrators, publisherName, summary, releaseDate, image, genres, seriesPrimary, seriesSecondary, language, runtimeLengthMin, formatType, isbn } = item

    const series = []
    if (seriesPrimary) {
      series.push({ series: seriesPrimary.name, sequence: this.cleanSeriesSequence(seriesPrimary.name, seriesPrimary.position || '') })
    }
    if (seriesSecondary) {
      series.push({ series: seriesSecondary.name, sequence: this.cleanSeriesSequence(seriesSecondary.name, seriesSecondary.position || '') })
    }

    let genresCleaned: unknown[] = []
    let tagsCleaned: unknown[] = []
    if (genres && Array.isArray(genres)) {
      genresCleaned = [...new Set(genres.filter((g) => g.type == 'genre').map((g) => g.name))]
      tagsCleaned = [...new Set(genres.filter((g) => g.type == 'tag').map((g) => g.name))]
    }

    return {
      title,
      subtitle: subtitle || null,
      author: authors ? authors.map(({ name }: Raw) => name).join(', ') : null,
      narrator: narrators ? narrators.map(({ name }: Raw) => name).join(', ') : null,
      publisher: publisherName,
      publishedYear: releaseDate ? releaseDate.split('-')[0] : null,
      description: summary || null,
      cover: image,
      asin,
      isbn,
      genres: genresCleaned.length ? genresCleaned : null,
      tags: tagsCleaned.length ? tagsCleaned : null,
      series: series.length ? series : null,
      language: language ? language.charAt(0).toUpperCase() + language.slice(1) : null,
      duration: runtimeLengthMin && !isNaN(runtimeLengthMin) ? Number(runtimeLengthMin) : 0,
      region: item.region || null,
      rating: item.rating || null,
      abridged: formatType === 'abridged',
      explicit: !!item.isAdult
    }
  }

  async asinSearch(asin: string, region: string, timeout: number = this.#responseTimeout): Promise<Raw> {
    if (!asin) return null
    if (!timeout || isNaN(timeout)) timeout = this.#responseTimeout

    asin = encodeURIComponent(asin.toUpperCase())
    const regionQuery = region ? `?region=${region}` : ''
    const url = `https://api.audnex.us/books/${asin}${regionQuery}`
    logger.debug(`[Audible] ASIN url: ${url}`)
    try {
      // Plain fetch: legacy's call to this fixed public host is unguarded (providers/Audible.js:106).
      const data = await httpGet(this.fetch, url, { timeout })
      if (!data?.asin) return null
      return data
    } catch (error) {
      logger.error('[Audible] ASIN search error', messageOf(error))
      return null
    }
  }

  async search(title: string, author: string, asin: string | undefined, region: string, timeout: number = this.#responseTimeout): Promise<Raw[]> {
    if (region && !this.regionMap[region]) {
      logger.error(`[Audible] search: Invalid region ${region}`)
      region = ''
    }
    if (!timeout || isNaN(timeout)) timeout = this.#responseTimeout

    let items: Raw[] = []
    if (asin && isValidASIN(asin.toUpperCase())) {
      const item = await this.asinSearch(asin, region, timeout)
      if (item) items.push(item)
    }

    if (!items.length && isValidASIN(title.toUpperCase())) {
      const item = await this.asinSearch(title, region, timeout)
      if (item) items.push(item)
    }

    if (!items.length) {
      const queryObj: Record<string, string> = { num_results: '10', products_sort_by: 'Relevance', title }
      if (author) queryObj.author = author
      const queryString = new URLSearchParams(queryObj).toString()
      const tld = region ? this.regionMap[region] : '.com'
      const url = `https://api.audible${tld}/1.0/catalog/products?${queryString}`
      logger.debug(`[Audible] Search url: ${url}`)
      try {
        // Plain fetch: legacy's call to this fixed public host is unguarded (providers/Audible.js:158).
        const data = await httpGet(this.fetch, url, { timeout })
        items = !data?.products ? [] : await Promise.all(data.products.map((result: Raw) => this.asinSearch(result.asin, region, timeout)))
      } catch (error) {
        logger.error('[Audible] query search error', messageOf(error))
        items = []
      }
    }
    return items.filter(Boolean).map((item) => this.cleanResult(item)) || []
  }
}
