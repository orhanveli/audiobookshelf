import { logger } from '../../../lib/logger'
import { httpGet, withAxiosParams, type Fetch, type Raw } from '../http'
import { looseIsNaN } from '../text'

export interface MusicBrainzTrackSearch {
  artist?: string
  isrc?: string
  title?: string
  album?: string
  limit?: unknown
}

/**
 * Legacy `providers/MusicBrainz.js`. Legacy passes its `User-Agent` header as a third `axios.get` argument, which axios
 * ignores, so no `User-Agent` of its own is sent; ported as is (porting/metadata.md).
 */
export class MusicBrainz {
  constructor(private readonly fetch: Fetch) {}

  /** https://musicbrainz.org/doc/MusicBrainz_API/Search */
  async searchTrack(options: MusicBrainzTrackSearch): Promise<Raw[]> {
    const luceneParts: string[] = []
    if (options.artist) luceneParts.push(`artist:${options.artist}`)
    if (options.isrc) luceneParts.push(`isrc:${options.isrc}`)
    if (options.title) luceneParts.push(`recording:${options.title}`)
    if (options.album) luceneParts.push(`release:${options.album}`)
    if (!luceneParts.length) {
      logger.error(`[MusicBrainz] Invalid search options - must have at least one of artist, isrc, title, album`)
      return []
    }

    const url = withAxiosParams('https://musicbrainz.org/ws/2/recording', {
      query: luceneParts.join(' AND '),
      limit: options.limit === null || looseIsNaN(options.limit) ? 15 : Number(options.limit),
      fmt: 'json'
    })
    try {
      // Plain fetch: legacy's call to this fixed public host is unguarded (providers/MusicBrainz.js:43).
      const data = await httpGet(this.fetch, url)
      return data.recordings || []
    } catch (error) {
      logger.error(`[MusicBrainz] search request error`, error)
      return []
    }
  }
}
