import { logger } from '../../lib/logger'
import type { ITunes, ITunesPodcastSearchResult } from './providers/itunes'

/** Legacy `finders/PodcastFinder.js`. */
export class PodcastFinder {
  constructor(readonly iTunesApi: ITunes) {}

  async search(term: string, options: { country?: string } = {}): Promise<ITunesPodcastSearchResult[] | null> {
    if (!term) return null
    logger.debug(`[iTunes] Searching for podcast with term "${term}"`)
    const results = await this.iTunesApi.searchPodcasts(term, options)
    logger.debug(`[iTunes] Podcast search for "${term}" returned ${results.length} results`)
    return results
  }

  async findCovers(term: string): Promise<string[] | null> {
    if (!term) return null
    logger.debug(`[iTunes] Searching for podcast covers with term "${term}"`)
    const results = await this.iTunesApi.searchPodcasts(term)
    if (!results) return []
    return results.map((r) => r.cover).filter((r): r is string => !!r)
  }
}
