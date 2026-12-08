import type { LibraryItem, PodcastEpisode } from './library-item'
import type { Author, Series } from './misc'

export type MediaType = 'book' | 'podcast'

export interface LibraryFolder {
  id: string
  fullPath: string
  libraryId: string
  addedAt: number
}

export interface LibrarySettings {
  coverAspectRatio: number
  disableWatcher: boolean
  autoScanCronExpression: string | null
  skipMatchingMediaWithAsin: boolean
  skipMatchingMediaWithIsbn: boolean
  audiobooksOnly: boolean
  epubsAllowScriptedContent: boolean
  hideSingleBookSeries: boolean
  onlyShowLaterBooksInContinueSeries: boolean
  metadataPrecedence: string[]
  markAsFinishedTimeRemaining?: number
  markAsFinishedPercentComplete?: number | null
  podcastSearchRegion?: string
}

/** Legacy `Library.toOldJSON()`. */
export interface Library {
  id: string
  name: string
  folders: LibraryFolder[]
  displayOrder: number
  icon: string
  mediaType: MediaType
  provider: string
  settings: LibrarySettings
  lastScan: number | null
  lastScanVersion: string | null
  createdAt: number
  lastUpdate: number
}

export interface FilterDataEntity {
  id: string
  name: string
}

/** `GET /api/libraries/:id?include=filterdata` `filterdata`. */
export interface FilterData {
  authors: FilterDataEntity[]
  genres: string[]
  tags: string[]
  series: FilterDataEntity[]
  narrators: string[]
  languages: string[]
  publishers: string[]
  publishedDecades: string[]
  bookCount?: number
  authorCount?: number
  seriesCount?: number
  podcastCount?: number
  numIssues?: number
  loadedAt?: number
}

export interface LibraryWithFilterData {
  library: Library
  filterdata: FilterData
  issues: number
  numUserPlaylists: number
}

/** `GET /api/libraries/:id/search?q=` (global search menu and the search page). */
export interface LibrarySearchResults {
  book?: { libraryItem: LibraryItem }[]
  podcast?: { libraryItem: LibraryItem }[]
  episodes?: { libraryItem: LibraryItem & { recentEpisode: PodcastEpisode } }[]
  authors?: (Author & { numBooks?: number })[]
  series?: { series: Series; books: LibraryItem[] }[]
  tags?: { name: string; numItems: number }[]
  genres?: { name: string; numItems: number }[]
  narrators?: { name: string; numBooks: number }[]
}
