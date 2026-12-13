import type { BaseDeps } from '../deps'
import { CollectionService } from '../services/collections-feeds/collections'
import { FeedService } from '../services/collections-feeds/feeds'
import { PlaylistService } from '../services/collections-feeds/playlists'
import type { AreaBag } from '.'

/** A5 collections, playlists and RSS feeds (`/feed`): the services built for this area, reached as `deps.areas.<area>` (owned by the area's worker). */
export interface CollectionsFeedsArea extends AreaBag {
  /** Legacy `models/Collection.js` (A5.3 reads `getCollectionExpandedById`). */
  collections: CollectionService
  /** Legacy `models/Playlist.js`. */
  playlists: PlaylistService
  /** Legacy `RssFeedManager` (opening, updating and serving feeds) on S7's `FeedCore`. */
  feeds: FeedService
}

export function createCollectionsFeedsArea(base: BaseDeps): CollectionsFeedsArea {
  const collections = new CollectionService({ db: base.db })
  return {
    collections,
    playlists: new PlaylistService({ db: base.db }),
    feeds: new FeedService({ db: base.db, feeds: base.feeds, libraryItems: base.libraryItems, collections, ports: base.ports })
  }
}
