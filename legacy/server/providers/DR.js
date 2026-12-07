const axios = require('axios').default
const Logger = require('../Logger')

/**
 * D&R (dr.com.tr) Turkish book store.
 * No public API: search results page gives product links, product pages carry schema.org Book JSON-LD.
 */
class DR {
  #responseTimeout = 10000
  // Each result needs its own product page request
  #maxResults = 5
  #baseUrl = 'https://www.dr.com.tr'

  /**
   * @param {string} html search results page
   * @returns {string[]} product page paths
   */
  parseSearchResults(html) {
    const paths = [...html.matchAll(/href=['"](\/kitap\/[^'"]+urunno=\d+)['"]/g)].map((m) => m[1])
    return [...new Set(paths)].slice(0, this.#maxResults)
  }

  /**
   * @param {string} html product page
   * @returns {Object|null}
   */
  parseProductPage(html) {
    for (const [, json] of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g)) {
      let data
      try {
        // D&R emits raw newlines inside JSON strings
        data = JSON.parse(json.replace(/[\u0000-\u001f]+/g, ' '))
      } catch {
        continue
      }
      const book = [].concat(data).find((d) => [].concat(d?.['@type']).includes('Book'))
      if (book) return this.cleanResult(book)
    }
    return null
  }

  cleanResult(book) {
    const authors = [].concat(book.author || []).map((a) => a?.name?.trim()).filter(Boolean)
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
      cover: [].concat(book.image || [])[0] || null,
      isbn: book.gtin13 || null,
      language: book.inLanguage || null,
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

    const query = [title, author].filter(Boolean).join(' ')
    const url = `${this.#baseUrl}/search?q=${encodeURIComponent(query)}`
    Logger.debug(`[DR] Search url: ${url}`)
    const html = await axios
      .get(url, { timeout, responseType: 'text' })
      .then((res) => res.data || '')
      .catch((error) => {
        Logger.error('[DR] search error', error.message)
        return ''
      })

    const books = await Promise.all(
      this.parseSearchResults(html).map((path) =>
        axios
          .get(`${this.#baseUrl}${path}`, { timeout, responseType: 'text' })
          .then((res) => this.parseProductPage(res.data || ''))
          .catch((error) => {
            Logger.error(`[DR] product page "${path}" error`, error.message)
            return null
          })
      )
    )
    return books.filter(Boolean)
  }
}

module.exports = DR
