import { logger } from '../../../lib/logger'
import { httpGet, messageOf, type Fetch, type Raw } from '../http'

/**
 * Legacy `providers/DR.js`: D&R (dr.com.tr) Turkish book store. No public API: the search results page gives product links,
 * product pages carry schema.org Book JSON-LD.
 */
export class DR {
  readonly #responseTimeout = 10000
  // Each result needs its own product page request
  readonly #maxResults = 5
  readonly #baseUrl = 'https://www.dr.com.tr'

  constructor(private readonly fetch: Fetch) {}

  parseSearchResults(html: string): string[] {
    const paths = [...html.matchAll(/href=['"](\/kitap\/[^'"]+urunno=\d+)['"]/g)].map((m) => m[1]!)
    return [...new Set(paths)].slice(0, this.#maxResults)
  }

  parseProductPage(html: string): Raw {
    for (const [, json] of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g)) {
      let data: Raw
      try {
        // D&R emits raw newlines inside JSON strings
        data = JSON.parse(json!.replace(/[\u0000-\u001f]+/g, ' '))
      } catch {
        continue
      }
      const book = ([] as Raw[]).concat(data).find((d) => ([] as Raw[]).concat(d?.['@type']).includes('Book'))
      if (book) return this.cleanResult(book)
    }
    return null
  }

  cleanResult(book: Raw): Raw {
    const authors = ([] as Raw[])
      .concat(book.author || [])
      .map((a) => a?.name?.trim())
      .filter(Boolean)
    // Description ends with a glued "Sayfa Sayısı: 80Baskı Yılı: 2016Dili: ...Yayınevi: ..." block
    const description = (book.description || '').replace(/\s*Sayfa Sayısı:[\s\S]*$/, '').trim()

    return {
      id: book.sku || null,
      title: book.name || null,
      subtitle: null,
      author: authors.length ? authors.join(', ') : null,
      publisher: book.publisher?.name || null,
      publishedYear: book.datePublished ? String(book.datePublished).slice(0, 4) : null,
      description: description || null,
      cover: ([] as Raw[]).concat(book.image || [])[0] || null,
      isbn: book.gtin13 || null,
      language: book.inLanguage || null,
      genres: null
    }
  }

  /** Plain fetch: legacy's calls to this fixed public host are unguarded (providers/DR.js:74, 84). Legacy asks for `responseType: 'text'`, which axios 0.27 ignores for a JSON body (parsed anyway). */
  private getText(url: string, timeout: number): Promise<Raw> {
    return httpGet(this.fetch, url, { timeout })
  }

  async search(title: string, author: string, timeout: number = this.#responseTimeout): Promise<Raw[]> {
    if (!timeout || isNaN(timeout)) timeout = this.#responseTimeout

    const query = [title, author].filter(Boolean).join(' ')
    const url = `${this.#baseUrl}/search?q=${encodeURIComponent(query)}`
    logger.debug(`[DR] Search url: ${url}`)
    const html = await this.getText(url, timeout)
      .then((data) => data || '')
      .catch((error) => {
        logger.error('[DR] search error', messageOf(error))
        return ''
      })

    const books = await Promise.all(
      this.parseSearchResults(html).map((path) =>
        this.getText(`${this.#baseUrl}${path}`, timeout)
          .then((data) => this.parseProductPage(data || ''))
          .catch((error) => {
            logger.error(`[DR] product page "${path}" error`, messageOf(error))
            return null
          })
      )
    )
    return books.filter(Boolean)
  }
}
