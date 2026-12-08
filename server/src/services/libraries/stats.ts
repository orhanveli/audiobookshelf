import { and, eq, sql } from 'drizzle-orm'
import type { Db } from '../../db'
import { books, libraryItems, playlists, podcasts, type UserRow } from '../../db/schema'
import type { FilterDataCache, LibraryFilterData } from '../filter-data-cache'
import type { LibraryWithFolders } from '../libraries'
import { userPermissionBookWhere, userPermissionPodcastWhere } from '../permission-filters'
import { getAuthorsTotalCount, getAuthorsWithCount } from '../queries/author-filters'
import { getFilterData } from '../queries/library-filters'
import { getLargestItems, TextSearch } from '../queries/library-item-filters'
import { getBookGenresWithCount, getBookLibraryStats, getLongestBooks, searchBooks } from '../queries/library-items-book-filters'
import { getLongestPodcasts, getPodcastGenresWithCount, getPodcastLibraryStats, searchPodcasts } from '../queries/library-items-podcast-filters'

/** Filter data, stats and search of a library (legacy `libraryFilters`, `libraryItemFilters` and the `LibraryController` handlers on them). */
export class LibraryStatsService {
  private readonly db: Db
  private readonly filterData: FilterDataCache
  private readonly supportsUnaccent: boolean

  constructor({ db, filterData, supportsUnaccent }: { db: Db; filterData: FilterDataCache; supportsUnaccent: boolean }) {
    this.db = db
    this.filterData = filterData
    this.supportsUnaccent = supportsUnaccent
  }

  /** Legacy `libraryFilters.getFilterData`, with its 30-minute cache in `deps.filterData`. */
  getFilterData(mediaType: string, libraryId: string): Promise<LibraryFilterData> {
    return getFilterData(this.db, this.filterData, mediaType, libraryId)
  }

  /** Legacy `Playlist.getNumPlaylistsForUserAndLibrary`. */
  getNumPlaylistsForUserAndLibrary(userId: string, libraryId: string): Promise<number> {
    return this.db.$count(playlists, and(eq(playlists.userId, userId), eq(playlists.libraryId, libraryId)))
  }

  /** `?include=stats` on `GET /libraries`: legacy's per-library `stats`; undefined for a media type that is neither. */
  getLibraryListStats(library: { id: string; mediaType: string | null }) {
    if (library.mediaType === 'book') return getBookLibraryStats(this.db, library.id)
    if (library.mediaType === 'podcast') return getPodcastLibraryStats(this.db, library.id)
    return Promise.resolve(undefined)
  }

  /** Legacy `LibraryController.stats`, keys in legacy's order. */
  async getStats(library: LibraryWithFolders, user: UserRow) {
    // Fixed legacy leak (P2-R21): the item lists (largest, longest) only hold items the user may see. The authors and genres
    // aggregates stay library-wide as in legacy (known leak, porting/libraries.md).
    const mediaPermission = library.mediaType === 'book' ? userPermissionBookWhere(user) : userPermissionPodcastWhere(user)
    const table = library.mediaType === 'book' ? books : podcasts
    const permitted = mediaPermission ? sql`${libraryItems.mediaId} IN (SELECT id FROM ${table} WHERE ${mediaPermission})` : undefined
    const stats: Record<string, unknown> = { largestItems: await getLargestItems(this.db, library.id, 10, permitted) }
    if (library.mediaType === 'book') {
      const authors = await getAuthorsWithCount(this.db, library.id, 10)
      const genres = await getBookGenresWithCount(this.db, library.id)
      const bookStats = await getBookLibraryStats(this.db, library.id)
      const longestBooks = await getLongestBooks(this.db, library.id, 10, user)
      stats.totalAuthors = await getAuthorsTotalCount(this.db, library.id)
      stats.authorsWithCount = authors
      stats.totalGenres = genres.length
      stats.genresWithCount = genres
      stats.totalItems = bookStats.totalItems
      stats.longestItems = longestBooks
      stats.totalSize = bookStats.totalSize
      stats.totalDuration = bookStats.totalDuration
      stats.numAudioTracks = bookStats.numAudioFiles
    } else {
      const genres = await getPodcastGenresWithCount(this.db, library.id)
      const podcastStats = await getPodcastLibraryStats(this.db, library.id)
      const longestPodcasts = await getLongestPodcasts(this.db, library.id, 10, user)
      stats.totalGenres = genres.length
      stats.genresWithCount = genres
      stats.totalItems = podcastStats.totalItems
      stats.longestItems = longestPodcasts
      stats.totalSize = podcastStats.totalSize
      stats.totalDuration = podcastStats.totalDuration
      stats.numAudioTracks = podcastStats.numAudioFiles
    }
    return stats
  }

  /** Legacy `libraryItemFilters.search`: the matches of a trimmed query (`offset` 0). */
  async search(library: LibraryWithFolders, user: UserRow, query: string, limit: number) {
    const text = await TextSearch.create(this.db, this.supportsUnaccent, query)
    return library.mediaType === 'book' ? searchBooks(this.db, library, user, query, limit, 0, text) : searchPodcasts(this.db, library, user, query, limit, 0, text)
  }
}
