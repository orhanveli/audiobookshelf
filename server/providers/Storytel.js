const axios = require('axios').default
const Logger = require('../Logger')

class Storytel {
  #responseTimeout = 10000

  constructor() {
    // Storytel market (country code used in BookFinder provider keys) => request_locale
    this.regionLocaleMap = {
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
  }

  /**
   * @param {Object} item book entry from Storytel search.action
   * @returns {Object}
   */
  cleanResult(item) {
    const { book, abook, ebook } = item
    const format = abook || ebook || {}
    const coverPath = abook ? book.largeCover : book.largeCoverE || book.largeCover

    const series = (book.series || []).map((s) => ({
      series: s.name,
      sequence: book.seriesOrder > 0 ? String(book.seriesOrder) : ''
    }))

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

  /**
   * @param {string} title
   * @param {string} author
   * @param {string} region key of regionLocaleMap
   * @param {number} [timeout] response timeout in ms
   * @returns {Promise<Object[]>}
   */
  async search(title, author, region, timeout = this.#responseTimeout) {
    if (!timeout || isNaN(timeout)) timeout = this.#responseTimeout
    const locale = this.regionLocaleMap[region]
    if (!locale) {
      Logger.error(`[Storytel] Invalid region "${region}"`)
      return []
    }

    const query = [title, author].filter(Boolean).join(' ')
    const url = `https://www.storytel.com/api/search.action?request_locale=${locale}&q=${encodeURIComponent(query)}`
    Logger.debug(`[Storytel] Search url: ${url}`)
    const books = await axios
      .get(url, { timeout })
      .then((res) => res.data?.books || [])
      .catch((error) => {
        Logger.error('[Storytel] search error', error.message)
        return []
      })

    return books.filter((item) => item?.book).map((item) => this.cleanResult(item))
  }
}

module.exports = Storytel
