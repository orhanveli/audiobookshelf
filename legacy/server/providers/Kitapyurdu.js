const axios = require('axios').default
const Logger = require('../Logger')
const htmlSanitizer = require('../utils/htmlSanitizer')

/**
 * Kitapyurdu (kitapyurdu.com) Turkish book store.
 * No public API: search results page gives product cards, product pages carry the details.
 */
class Kitapyurdu {
  #responseTimeout = 10000
  // Each result needs its own product page request
  #maxResults = 5
  #baseUrl = 'https://www.kitapyurdu.com'

  #text(html) {
    return htmlSanitizer.stripAllTags(html || '').replace(/\s+/g, ' ').trim()
  }

  #normalize(str) {
    return (str || '').toLocaleLowerCase('tr').replace(/\s+/g, ' ').trim()
  }

  /**
   * Kitapyurdu search ranks title+author queries poorly, so search by title
   * and move cards whose author matches to the front.
   *
   * @param {string} html search results page
   * @param {string} [author]
   * @returns {string[]} product page urls
   */
  parseSearchResults(html, author) {
    const cards = []
    for (const [, block] of html.matchAll(/class="ky-product-labels"([\s\S]*?)class="ky-product-rating"/g)) {
      const url = block.match(/class="ky-product-title" href="(https:\/\/www\.kitapyurdu\.com\/kitap\/[^"?]+)/)?.[1]
      if (!url || cards.some((c) => c.url === url)) continue
      const cardAuthor = this.#text(block.match(/class="ky-product-author">([\s\S]*?)<\/span>/)?.[1])
      cards.push({ url, author: cardAuthor })
    }

    const wanted = this.#normalize(author)
    if (wanted) {
      const matches = (c) => this.#normalize(c.author).includes(wanted)
      cards.sort((a, b) => matches(b) - matches(a))
    }
    return cards.slice(0, this.#maxResults).map((c) => c.url)
  }

  /**
   * @param {string} html product page
   * @returns {Object|null}
   */
  parseProductPage(html) {
    let product = null
    for (const [, json] of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g)) {
      try {
        const data = JSON.parse(json.replace(/[\u0000-\u001f]+/g, ' '))
        product = [].concat(data['@graph'] || data).find((d) => d?.['@type'] === 'Product')
      } catch {
        continue
      }
      if (product) break
    }
    if (!product?.name) return null

    const attributes = {}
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

  /**
   * @param {string} title
   * @param {string} author
   * @param {number} [timeout] response timeout in ms
   * @returns {Promise<Object[]>}
   */
  async search(title, author, timeout = this.#responseTimeout) {
    if (!timeout || isNaN(timeout)) timeout = this.#responseTimeout

    const url = `${this.#baseUrl}/index.php?route=product/list&filter_name=${encodeURIComponent(title)}`
    Logger.debug(`[Kitapyurdu] Search url: ${url}`)
    const html = await axios
      .get(url, { timeout, responseType: 'text' })
      .then((res) => res.data || '')
      .catch((error) => {
        Logger.error('[Kitapyurdu] search error', error.message)
        return ''
      })

    const books = await Promise.all(
      this.parseSearchResults(html, author).map((productUrl) =>
        axios
          .get(productUrl, { timeout, responseType: 'text' })
          .then((res) => this.parseProductPage(res.data || ''))
          .catch((error) => {
            Logger.error(`[Kitapyurdu] product page "${productUrl}" error`, error.message)
            return null
          })
      )
    )
    return books.filter(Boolean)
  }
}

module.exports = Kitapyurdu
