import { logger } from '../../../lib/logger'
import { httpGet, messageOf, type Fetch, type Raw } from '../http'

/** Legacy `providers/Storytel.js`. */
export class Storytel {
  readonly #responseTimeout = 10000
  /** Storytel market (the country code in BookFinder's provider keys) to `request_locale`. */
  readonly regionLocaleMap: Record<string, string> = {
    se: 'sv',
    no: 'no',
    dk: 'da',
    fi: 'fi',
    is: 'is',
    nl: 'nl',
    de: 'de',
    es: 'es',
    pl: 'pl',
    tr: 'tr',
    bg: 'bg',
    it: 'it',
    th: 'th',
    id: 'id'
  }

  constructor(private readonly fetch: Fetch) {}

  cleanResult(item: Raw): Raw {
    const { book, abook, ebook } = item
    const format = abook || ebook || {}
    const coverPath = abook ? book.largeCover : book.largeCoverE || book.largeCover

    const series = (book.series || []).map((s: Raw) => ({ series: s.name, sequence: book.seriesOrder > 0 ? String(book.seriesOrder) : '' }))

    return {
      title: book.name,
      subtitle: null,
      author: book.authorsAsString || null,
      narrator: abook?.narratorAsString || null,
      publisher: format.publisher?.name || null,
      publishedYear: format.releaseDateFormat ? format.releaseDateFormat.slice(0, 4) : null,
      description: format.description || null,
      // 640x640 redirects to the full-size cover on covers.storytel.com
      cover: coverPath ? `https://www.storytel.com${coverPath.replace(/\d+x\d+/, '640x640')}` : null,
      isbn: format.isbn || null,
      genres: null,
      series: series.length ? series : null,
      language: book.language?.name || null,
      // abook.length is in milliseconds
      duration: abook?.length ? Math.round(abook.length / 60000) : 0,
      abridged: book.abridged === 1
    }
  }

  async search(title: string, author: string, region: string | undefined, timeout: number = this.#responseTimeout): Promise<Raw[]> {
    if (!timeout || isNaN(timeout)) timeout = this.#responseTimeout
    const locale = region === undefined ? undefined : this.regionLocaleMap[region]
    if (!locale) {
      logger.error(`[Storytel] Invalid region "${region}"`)
      return []
    }

    const query = [title, author].filter(Boolean).join(' ')
    const url = `https://www.storytel.com/api/search.action?request_locale=${locale}&q=${encodeURIComponent(query)}`
    logger.debug(`[Storytel] Search url: ${url}`)
    let books: Raw
    try {
      // Plain fetch: legacy's call to this fixed public host is unguarded (providers/Storytel.js:79).
      books = (await httpGet(this.fetch, url, { timeout }))?.books || []
    } catch (error) {
      logger.error('[Storytel] search error', messageOf(error))
      books = []
    }
    return books.filter((item: Raw) => item?.book).map((item: Raw) => this.cleanResult(item))
  }
}
