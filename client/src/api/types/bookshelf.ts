import type { LibraryItem, PodcastEpisode } from './library-item'
import type { Author, Collection, MediaItemShare, Playlist, RssFeed, Series } from './misc'

/** Which list a `LazyBookshelf` shows (legacy `entityName`: the bookshelf `page`, `items` for the library page). */
export type BookshelfEntity = 'items' | 'series' | 'series-books' | 'authors' | 'collections' | 'playlists' | 'search'

/** Legacy `LibraryItem.collapsedSeries` (`collapseseries=1`). */
export interface CollapsedSeries {
  id: string
  name: string
  nameIgnorePrefix?: string
  numBooks: number
  libraryItemIds: string[]
  seriesSequenceList?: string
}

/** A library item as the bookshelf and the home shelves get it (minified, with the extras the queries add). */
export type ShelfLibraryItem = LibraryItem & {
  collapsedSeries?: CollapsedSeries
  recentEpisode?: PodcastEpisode
  rssFeed?: RssFeed | null
  mediaItemShare?: MediaItemShare | null
  numEpisodesIncomplete?: number
}

/** `GET /api/libraries/:id/series` result and the home "series" shelf entity. */
export interface ShelfSeries extends Series {
  books: LibraryItem[]
  totalDuration?: number
  rssFeed?: RssFeed | null
  type?: string
}

/** `GET /api/libraries/:id/series/:seriesId?include=progress,rssfeed`. */
export interface SeriesProgress {
  libraryItemIds: string[]
  libraryItemIdsFinished: string[]
  isFinished: boolean
}

export interface SeriesWithProgress extends Series {
  progress?: SeriesProgress | null
  rssFeed?: RssFeed | null
}

export type ShelfAuthor = Author & { numBooks?: number; type?: string }

export interface ShelfNarrator {
  id?: string
  name: string
  numBooks?: number
  books?: LibraryItem[]
  type?: string
}

/** A search "tags" shelf entity (legacy `GroupCard` group). */
export interface ShelfGroup {
  name: string
  books: LibraryItem[]
  type: string
}

/** A bookshelf page: `GET /api/libraries/:id/<entity>?…&limit=&page=`. */
export interface EntitiesPage<T = BookshelfEntityValue> {
  results: T[]
  total: number
}

export type BookshelfEntityValue = ShelfLibraryItem | ShelfSeries | ShelfAuthor | Collection | Playlist

export type ShelfType = 'book' | 'podcast' | 'episode' | 'series' | 'authors' | 'narrators' | 'tags'

/** `GET /api/libraries/:id/personalized` shelf (and the search page's shelves). */
export interface PersonalizedShelf {
  id: string
  label: string
  labelStringKey: string
  type: ShelfType | string
  entities: (ShelfLibraryItem | ShelfSeries | ShelfAuthor | ShelfNarrator | ShelfGroup)[]
  total?: number
  /** Index of the first entity in all shelves (legacy `shelfStartIndex`, for shift-click ranges). */
  shelfStartIndex?: number
}

/** `GET /api/libraries/:id/narrators` row. */
export interface LibraryNarrator {
  id: string
  name: string
  numBooks: number
}

/** `GET /api/libraries/:id/stats`. */
export interface LibraryStats {
  totalItems: number
  totalAuthors?: number
  totalGenres?: number
  totalDuration: number
  totalSize: number
  numAudioTracks: number
  longestItems: { id: string; title: string; duration: number }[]
  largestItems: { id: string; title: string; size: number }[]
  authorsWithCount?: { id: string; name: string; count: number }[]
  genresWithCount: { genre: string; count: number }[]
}
