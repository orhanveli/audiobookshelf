import { logger } from '../../../lib/logger'
import { httpGet, messageOf, type Fetch, type Raw } from '../http'

/** Legacy `providers/GoogleBooks.js`. */
export class GoogleBooks {
  readonly #responseTimeout = 10000

  constructor(private readonly fetch: Fetch) {}

  extractIsbn(industryIdentifiers: Raw): string | null {
    if (!industryIdentifiers || !industryIdentifiers.length) return null
    const isbnObj = industryIdentifiers.find((i: Raw) => i.type === 'ISBN_13') || industryIdentifiers.find((i: Raw) => i.type === 'ISBN_10')
    if (isbnObj && isbnObj.identifier) return isbnObj.identifier
    return null
  }

  cleanResult(item: Raw): Raw {
    const { id, volumeInfo } = item
    if (!volumeInfo) return null
    const { title, subtitle, authors, publisher, publisherDate, description, industryIdentifiers, categories, imageLinks } = volumeInfo

    let cover = null
    // Selects the largest cover assuming the largest is the last key in the object
    if (imageLinks && Object.keys(imageLinks).length) {
      cover = imageLinks[Object.keys(imageLinks).pop()!]
      cover = cover?.replace(/^http:/, 'https:') || null
    }

    return {
      id,
      title,
      subtitle: subtitle || null,
      author: authors ? authors.join(', ') : null,
      publisher,
      publishedYear: publisherDate ? publisherDate.split('-')[0] : null,
      description,
      cover,
      genres: categories && Array.isArray(categories) ? [...categories] : null,
      isbn: this.extractIsbn(industryIdentifiers)
    }
  }

  async search(title: string, author: string, timeout: number = this.#responseTimeout): Promise<Raw[]> {
    if (!timeout || isNaN(timeout)) timeout = this.#responseTimeout

    let queryString = `q=intitle:${encodeURIComponent(title)}`
    if (author) queryString += `+inauthor:${encodeURIComponent(author)}`
    const url = `https://www.googleapis.com/books/v1/volumes?${queryString}`
    logger.debug(`[GoogleBooks] Search url: ${url}`)
    let items: Raw
    try {
      // Plain fetch: legacy's call to this fixed public host is unguarded (providers/GoogleBooks.js:61).
      const data = await httpGet(this.fetch, url, { timeout })
      items = !data || !data.items ? [] : data.items
    } catch (error) {
      logger.error('[GoogleBooks] Volume search error', messageOf(error))
      items = []
    }
    return items.map((item: Raw) => this.cleanResult(item))
  }
}
