import type { PlaylistRow } from '../db/schema'
import type { PlaylistExpanded } from '../services/playlist-core'
import { libraryItemToOldJSONExpanded, libraryItemToOldJSONMinified } from './library-item'
import { podcastEpisodeToOldJSONExpanded } from './podcast'

// Legacy `models/Playlist.js`. Key order is part of the contract with clients and the parity suite.

/** Legacy `Playlist.toOldJSON`. */
export function playlistToOldJSON(playlist: PlaylistRow) {
  return {
    id: playlist.id,
    name: playlist.name,
    libraryId: playlist.libraryId,
    userId: playlist.userId,
    description: playlist.description,
    lastUpdate: playlist.updatedAt.valueOf(),
    createdAt: playlist.createdAt.valueOf()
  }
}

/** Legacy `Playlist.toOldJSONExpanded`: a book entry carries the expanded library item, an episode entry the expanded episode and the minified item. */
export function playlistToOldJSONExpanded(playlist: PlaylistExpanded) {
  return {
    ...playlistToOldJSON(playlist),
    items: playlist.playlistMediaItems.map((entry) =>
      entry.mediaItemType === 'book'
        ? { libraryItemId: entry.libraryItem.id, libraryItem: libraryItemToOldJSONExpanded(entry.libraryItem) }
        : {
            episodeId: entry.mediaItemId,
            episode: podcastEpisodeToOldJSONExpanded(entry.episode, entry.libraryItem.id),
            libraryItemId: entry.libraryItem.id,
            libraryItem: libraryItemToOldJSONMinified(entry.libraryItem)
          }
    )
  }
}
