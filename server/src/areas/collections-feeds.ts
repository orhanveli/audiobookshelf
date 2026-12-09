import type { BaseDeps } from '../deps'
import { CollectionService } from '../services/collections-feeds/collections'
import { PlaylistService } from '../services/collections-feeds/playlists'
import type { AreaBag } from '.'

/** A5 collections, playlists and RSS feeds (`/feed`): the services built for this area, reached as `deps.areas.<area>` (owned by the area's worker). */
export interface CollectionsFeedsArea extends AreaBag {
  /** Legacy `models/Collection.js` (A5.3 reads `getCollectionExpandedById`). */
  collections: CollectionService
  /** Legacy `models/Playlist.js`. */
  playlists: PlaylistService
}

export function createCollectionsFeedsArea(base: BaseDeps): CollectionsFeedsArea {
  return { collections: new CollectionService({ db: base.db }), playlists: new PlaylistService({ db: base.db }) }
}
