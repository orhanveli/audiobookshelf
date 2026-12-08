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
