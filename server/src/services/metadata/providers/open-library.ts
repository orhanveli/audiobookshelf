import { logger } from '../../../lib/logger'
import { httpGet, messageOf, type Fetch, type Raw } from '../http'

/** Every result costs one more request, all sent at once: legacy's unlimited search gets 429 answers (upstream #5048). */
const SEARCH_LIMIT = 10

/** Legacy `providers/OpenLibrary.js`. */
export class OpenLibrary {
  readonly #responseTimeout = 10000
  readonly baseUrl = 'https://openlibrary.org'

  constructor(private readonly fetch: Fetch) {}

  /** `uri` starts with `/`, so the URL has a double slash after the host, as legacy sends it. */
  async get(uri: string, timeout: number = this.#responseTimeout): Promise<Raw> {
    if (!timeout || isNaN(timeout)) timeout = this.#responseTimeout
    try {
      // Plain fetch: legacy's call to this fixed public host is unguarded (providers/OpenLibrary.js:18).
      return await httpGet(this.fetch, `${this.baseUrl}/${uri}`, { timeout })
    } catch (error) {
      // Legacy prints this with console.error (no log level prefix).
      logger.error('Failed', messageOf(error))
      return null
    }
  }

  async isbnLookup(isbn: string): Promise<Raw> {
    const lookupData = await this.get(`/isbn/${isbn}`)
    if (!lookupData) return { errorCode: 404 }
    return lookupData
  }

  async getWorksData(worksKey: string): Promise<Raw> {
    const worksData = await this.get(`${worksKey}.json`)
    if (!worksData) return { errorMsg: 'Works Data Request failed', errorCode: 500 }
    if (!worksData.covers) worksData.covers = []
    const coverImages = worksData.covers.filter((c: Raw) => c > 0).map((c: Raw) => `https://covers.openlibrary.org/b/id/${c}-L.jpg`)
    let description = null
    if (worksData.description) {
      if (typeof worksData.description === 'string') description = worksData.description
      else description = worksData.description.value || null
    }
    return { id: worksKey.split('/').pop(), key: worksKey, covers: coverImages, first_publish_date: worksData.first_publish_date, description }
  }

  parsePublishYear(doc: Raw, worksData: Raw): string | null {
    if (doc.first_publish_year && !isNaN(doc.first_publish_year)) return String(doc.first_publish_year)
    if (worksData.first_publish_date) {
      const year = worksData.first_publish_date.split('-')[0]
      if (!isNaN(year)) return String(year)
    }
    return null
  }

  async cleanSearchDoc(doc: Raw): Promise<Raw> {
    const worksData = await this.getWorksData(doc.key)
    return {
      title: doc.title,
      author: doc.author_name ? doc.author_name.join(', ') : null,
      publishedYear: this.parsePublishYear(doc, worksData),
      edition: doc.cover_edition_key,
      cover: doc.cover_edition_key ? `https://covers.openlibrary.org/b/OLID/${doc.cover_edition_key}-L.jpg` : null,
      ...worksData
    }
  }

  async search(query: Record<string, string>): Promise<Raw> {
    const queryString = Object.keys(query)
      .map((key) => key + '=' + query[key])
      .join('&')
    const lookupData = await this.get(`/search.json?${queryString}&limit=${SEARCH_LIMIT}`)
    if (!lookupData) return { errorCode: 404 }
    return Promise.all(lookupData.docs.map((d: Raw) => this.cleanSearchDoc(d)))
  }

  async searchTitle(title: string, timeout: number = this.#responseTimeout): Promise<Raw> {
    const lookupData = await this.get(`/search.json?title=${encodeURIComponent(title)}&limit=${SEARCH_LIMIT}`, timeout)
    if (!lookupData) return { errorCode: 404 }
    return Promise.all(lookupData.docs.map((d: Raw) => this.cleanSearchDoc(d)))
  }
}
