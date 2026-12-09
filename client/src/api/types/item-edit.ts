/** `PATCH /api/items/:id/media` answer (legacy reads only `updated`). */
export interface MediaUpdateResult {
  updated?: boolean
  [extra: string]: unknown
}

/** `POST /api/items/:id/match` answer. */
export interface QuickMatchResult {
  updated?: boolean
  warning?: string
  [extra: string]: unknown
}

/** `POST /api/items/:id/scan` answer. */
export interface RescanResult {
  result?: 'UPDATED' | 'UPTODATE' | 'REMOVED' | string | null
}

/** `GET /api/podcasts/:id/checknew` answer. */
export interface CheckNewEpisodesResult {
  episodes?: unknown[]
}

/** A series as a metadata provider returns it. */
export interface MatchSeries {
  series: string
  sequence?: string | null
}

/** A series chip in the edit forms (legacy `seriesItems`): `id` is `new-…` for one not saved yet. */
export interface SeriesItem {
  id: string
  name: string
  sequence?: string | null
  displayName?: string
  [extra: string]: unknown
}

/**
 * One `GET /api/search/books|podcast` result (legacy `BookMatchCard` `book`). Books and podcasts share the fields the
 * match form reads; the podcast results are mapped to podcast metadata keys (`itunesPageUrl`, `itunesId`, `author`).
 */
export interface MatchResult {
  title?: string | null
  subtitle?: string | null
  author?: string | null
  narrator?: string | string[] | null
  description?: string | null
  descriptionPlain?: string | null
  publisher?: string | null
  publishedYear?: string | number | null
  series?: MatchSeries[] | SeriesItem[]
  genres?: string | string[] | null
  tags?: string | string[] | null
  language?: string | null
  isbn?: string | null
  asin?: string | null
  cover?: string | null
  covers?: string[]
  explicit?: boolean | null
  abridged?: boolean | null
  duration?: number | null
  matchConfidence?: number | null
  trackCount?: number
  feedUrl?: string | null
  releaseDate?: string | null
  itunesPageUrl?: string | null
  itunesId?: string | number | null
  pageUrl?: string | null
  id?: string | number | null
  artistName?: string | null
  [extra: string]: unknown
}

/** An expanded item's `libraryFiles` entry (the Cover tab reads image files). */
export interface LibraryFile {
  ino: string
  fileType: string
  metadata: { path: string; filename?: string; [extra: string]: unknown }
  [extra: string]: unknown
}
