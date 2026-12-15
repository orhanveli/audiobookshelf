import { logger } from '../../../lib/logger'
import { httpGet, messageOf, type Fetch, type Raw } from '../http'

/** Legacy `providers/FantLab.js`. */
export class FantLab {
  readonly #responseTimeout = 10000
  // Work types left out (https://api.fantlab.ru/config.json): 7 other, 11 essay, 12 article, 22 disser, 23 monography,
  // 24 study, 25 encyclopedy, 26 magazine, 46 sketch, 47 reportage, 49 excerpt, 51 interview, 52 review, 55 libretto,
  // 56 anthology series, 57 newspaper
  readonly _filterWorkType = [7, 11, 12, 22, 23, 24, 25, 26, 46, 47, 49, 51, 52, 55, 56, 57]
  readonly _baseUrl = 'https://api.fantlab.ru'

  constructor(private readonly fetch: Fetch) {}

  /** Plain fetch: legacy's calls to this fixed public host are unguarded (providers/FantLab.js:43, 72, 188). */
  private get(url: string, timeout: number): Promise<Raw> {
    return httpGet(this.fetch, url, { timeout })
  }

  async search(title: string, author: string, timeout: number = this.#responseTimeout): Promise<Raw[]> {
    if (!timeout || isNaN(timeout)) timeout = this.#responseTimeout

    let searchString = encodeURIComponent(title)
    if (author) searchString += encodeURIComponent(' ' + author)
    const url = `${this._baseUrl}/search-works?q=${searchString}&page=1&onlymatches=1`
    logger.debug(`[FantLab] Search url: ${url}`)
    const items = await this.get(url, timeout)
      .then((data) => data || [])
      .catch((error) => {
        logger.error('[FantLab] search error', messageOf(error))
        return []
      })

    return Promise.all(items.map(async (item: Raw) => await this.getWork(item, timeout))).then((resArray) => resArray.filter(Boolean))
  }

  async getWork(item: Raw, timeout: number = this.#responseTimeout): Promise<Raw> {
    if (!timeout || isNaN(timeout)) timeout = this.#responseTimeout
    const { work_id, work_type_id } = item
    if (this._filterWorkType.includes(work_type_id)) return null

    const url = `${this._baseUrl}/work/${work_id}/extended`
    const bookData = await this.get(url, timeout)
      .then((data) => data || null)
      .catch((error) => {
        logger.error(`[FantLab] work info request for url "${url}" error`, messageOf(error))
        return null
      })
    if (!bookData) return null
    return this.cleanBookData(bookData, timeout)
  }

  async cleanBookData(bookData: Raw, timeout: number = this.#responseTimeout): Promise<Raw> {
    const { authors, work_name_alts, work_id, work_name, work_year, work_description, image, classificatory, editions_blocks } = bookData

    const subtitle = Array.isArray(work_name_alts) ? work_name_alts[0] : null
    const authorNames = authors.map((au: Raw) => (au.name || '').trim()).filter((au: string) => au)
    const imageAndIsbn = await this.tryGetCoverFromEditions(editions_blocks, timeout)
    const imageToUse = imageAndIsbn?.imageUrl || image

    return {
      id: work_id,
      title: work_name,
      subtitle: subtitle || null,
      author: authorNames.length ? authorNames.join(', ') : null,
      publisher: null,
      publishedYear: work_year,
      description: work_description,
      cover: imageToUse ? `https://fantlab.ru${imageToUse}` : null,
      genres: this.tryGetGenres(classificatory),
      isbn: imageAndIsbn?.isbn || null
    }
  }

  tryGetGenres(classificatory: Raw): Raw[] {
    if (!classificatory || !classificatory.genre_group) return []
    // genre_group_id 1: genres and subgenres (2 general characteristics, 3 arena, 4 duration of action, 5 recommended age,
    // 6 story moves, 7 story linearity)
    const genresGroup = classificatory.genre_group.find((group: Raw) => group.genre_group_id == 1)
    if (!genresGroup || !genresGroup.genre || !genresGroup.genre.length) return []
    const rootGenre = genresGroup.genre[0]
    const { label } = rootGenre
    return [label].concat(this.tryGetSubGenres(rootGenre))
  }

  tryGetSubGenres(rootGenre: Raw): Raw[] {
    if (!rootGenre.genre || !rootGenre.genre.length) return []
    return rootGenre.genre.map((g: Raw) => g.label).filter((g: Raw) => g)
  }

  async tryGetCoverFromEditions(editions: Raw, timeout: number = this.#responseTimeout): Promise<{ imageUrl: string | null; isbn: Raw } | null> {
    if (!editions) return null
    // 30 = audio, 10 = paper. Prefer audio if available
    const bookEditions = editions['30'] || editions['10']
    if (!bookEditions || !bookEditions.list || !bookEditions.list.length) return null

    const lastEdition = bookEditions.list.pop()
    const editionId = lastEdition['edition_id']
    const isbn = lastEdition['isbn'] || null // get only from paper edition
    return { imageUrl: await this.getCoverFromEdition(editionId, timeout), isbn }
  }

  async getCoverFromEdition(editionId: Raw, timeout: number = this.#responseTimeout): Promise<string | null> {
    if (!editionId) return null
    if (!timeout || isNaN(timeout)) timeout = this.#responseTimeout

    const url = `${this._baseUrl}/edition/${editionId}`
    const editionInfo = await this.get(url, timeout)
      .then((data) => data || null)
      .catch((error) => {
        logger.error(`[FantLab] search cover from edition with url "${url}" error`, messageOf(error))
        return null
      })
    return editionInfo?.image || null
  }
}
