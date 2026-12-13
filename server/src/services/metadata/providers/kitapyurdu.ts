import { logger } from '../../../lib/logger'
import { stripAllTags } from '../../../lib/sanitize'
import { httpGet, messageOf, type Fetch, type Raw } from '../http'

/**
 * Legacy `providers/Kitapyurdu.js`: Kitapyurdu (kitapyurdu.com) Turkish book store. No public API: the search results page
 * gives product cards, product pages carry the details.
 */
export class Kitapyurdu {
  readonly #responseTimeout = 10000
  // Each result needs its own product page request
  readonly #maxResults = 5
  readonly #baseUrl = 'https://www.kitapyurdu.com'

  constructor(private readonly fetch: Fetch) {}

  #text(html: string | undefined): string {
    return stripAllTags(html || '')
      .replace(/\s+/g, ' ')
      .trim()
  }

  #normalize(str: string | undefined): string {
    return (str || '').toLocaleLowerCase('tr').replace(/\s+/g, ' ').trim()
  }

  /** Kitapyurdu ranks title+author queries poorly, so search by title and move cards whose author matches to the front. */
  parseSearchResults(html: string, author?: string): string[] {
    const cards: { url: string; author: string }[] = []
    for (const [, block] of html.matchAll(/class="ky-product-labels"([\s\S]*?)class="ky-product-rating"/g)) {
      const url = block!.match(/class="ky-product-title" href="(https:\/\/www\.kitapyurdu\.com\/kitap\/[^"?]+)/)?.[1]
      if (!url || cards.some((c) => c.url === url)) continue
      const cardAuthor = this.#text(block!.match(/class="ky-product-author">([\s\S]*?)<\/span>/)?.[1])
      cards.push({ url, author: cardAuthor })
    }

    const wanted = this.#normalize(author)
    if (wanted) {
      const matches = (c: { author: string }) => Number(this.#normalize(c.author).includes(wanted))
      cards.sort((a, b) => matches(b) - matches(a))
    }
    return cards.slice(0, this.#maxResults).map((c) => c.url)
  }

  parseProductPage(html: string): Raw {
    let product: Raw = null
    for (const [, json] of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g)) {
      try {
        const data = JSON.parse(json!.replace(/[\u0000-\u001f]+/g, ' '))
        product = ([] as Raw[]).concat(data['@graph'] || data).find((d) => d?.['@type'] === 'Product')
      } catch {
        continue
      }
      if (product) break
    }
    if (!product?.name) return null

    const attributes: Record<string, string> = {}
    for (const [, label, value] of html.matchAll(/ky-pd-attributes__label">([\s\S]*?)<\/span>\s*<span class="ky-pd-attributes__value">([\s\S]*?)<\/span>/g)) {
      attributes[this.#text(label).replace(/:$/, '')] = this.#text(value)
    }

    // Heading lists authors (/yazar/) then the publisher (/yayinevi/)
    const authors = [...html.matchAll(/<a class="ky-pd-heading__author\s*" href="[^"]*\/yazar\/[^"]*">([\s\S]*?)<\/a>/g)].map((m) => this.#text(m[1]).replace(/,$/, '')).filter(Boolean)
    const description = html.match(/ky-pd-about__description-content">([\s\S]*?)<\/span>\s*<\/span>/)?.[1]?.trim() || product.description || null
    const year = attributes['Yayın Tarihi']?.match(/\d{4}/)?.[0] || null
    const language = attributes['Dil'] ? attributes['Dil'].toLocaleLowerCase('tr').replace(/^./, (c) => c.toLocaleUpperCase('tr')) : null

    return {
      id: product.sku || null,
      title: product.name,
      subtitle: null,
      author: authors.length ? authors.join(', ') : null,
      publisher: product.brand?.name || null,
      publishedYear: year,
      description,
      cover: product.image || null,
      isbn: product.gtin13 || attributes['ISBN'] || null,
      language,
      genres: null
    }
  }

  /** Plain fetch: legacy's calls to this fixed public host are unguarded (providers/Kitapyurdu.js:102, 112). Legacy asks for `responseType: 'text'`, which axios 0.27 ignores for a JSON body (parsed anyway). */
  private getText(url: string, timeout: number): Promise<Raw> {
    return httpGet(this.fetch, url, { timeout })
  }

  async search(title: string, author: string, timeout: number = this.#responseTimeout): Promise<Raw[]> {
    if (!timeout || isNaN(timeout)) timeout = this.#responseTimeout

    const url = `${this.#baseUrl}/index.php?route=product/list&filter_name=${encodeURIComponent(title)}`
    logger.debug(`[Kitapyurdu] Search url: ${url}`)
    const html = await this.getText(url, timeout)
      .then((data) => data || '')
      .catch((error) => {
        logger.error('[Kitapyurdu] search error', messageOf(error))
        return ''
      })

    const books = await Promise.all(
      this.parseSearchResults(html, author).map((productUrl) =>
        this.getText(productUrl, timeout)
          .then((data) => this.parseProductPage(data || ''))
          .catch((error) => {
            logger.error(`[Kitapyurdu] product page "${productUrl}" error`, messageOf(error))
            return null
          })
      )
    )
    return books.filter(Boolean)
  }
}
