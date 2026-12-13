import type { ExpandedBookMedia } from './item-page'
import type { BookLibraryItem, LibraryItem, PodcastEpisode } from './library-item'
import type { Author, Collection, Playlist, RssFeed } from './misc'

/** A book of an expanded collection (`LibraryItem.toOldJSONExpanded()`: media carries its tracks). */
export type ExpandedBook = BookLibraryItem & { media: ExpandedBookMedia }

/** `GET /api/collections/:id?include=rssfeed` (legacy `Collection.toOldJSONExpanded()` plus the open feed). */
export interface ExpandedCollection extends Omit<Collection, 'books' | 'rssFeed'> {
  books: ExpandedBook[]
  rssFeed?: RssFeed | null
}

/** A playlist entry with its expanded library item (and episode). */
export interface ExpandedPlaylistItem {
  libraryItemId: string
  episodeId: string | null
  libraryItem: LibraryItem
  episode?: PodcastEpisode
}

/** `GET /api/playlists/:id` (legacy `Playlist.toOldJSONExpanded()`). */
export interface ExpandedPlaylist extends Omit<Playlist, 'items'> {
  items: ExpandedPlaylistItem[]
}

/** `GET /api/authors/:id?include=items,series`. */
export interface AuthorWithItems extends Author {
  libraryItems?: LibraryItem[]
  series?: { id: string; name: string; items: LibraryItem[] }[]
}

/** `PATCH /api/authors/:id`. */
export interface AuthorUpdateResult {
  author?: Author
  updated?: boolean
  merged?: boolean
}

/** `POST /api/authors/:id/match`. */
export interface AuthorMatchResult {
  author: Author
  updated: boolean
}

/** `DELETE` / `POST /api/authors/:id/image`. */
export interface AuthorImageResult {
  author: Author
}
