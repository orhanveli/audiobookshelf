import { logger } from '../../../lib/logger'
import { httpGet, messageOf, type Fetch, type Raw } from '../http'

/** Legacy `providers/AudiobookCovers.js`. */
export class AudiobookCovers {
  readonly #responseTimeout = 10000

  constructor(private readonly fetch: Fetch) {}

  async search(search: string, timeout: number = this.#responseTimeout): Promise<{ cover: string }[]> {
    if (!timeout || isNaN(timeout)) timeout = this.#responseTimeout

    // axios appends URLSearchParams `params` with their own `toString()`.
    const url = `https://api.audiobookcovers.com/cover/bytext/?${new URLSearchParams([['q', search]]).toString()}`
    let items: Raw
    try {
      // Plain fetch: legacy's call to this fixed public host is unguarded (providers/AudiobookCovers.js:20).
      items = (await httpGet(this.fetch, url, { timeout })) || []
    } catch (error) {
      logger.error('[AudiobookCovers] Cover search error', messageOf(error))
      items = []
    }
    return items.map((item: Raw) => ({ cover: item.versions.png.original }))
  }
}
