import type { BaseDeps } from '../deps'
import { CollectionService } from '../services/collections-feeds/collections'
import type { AreaBag } from '.'

/** A5 collections, playlists and RSS feeds (`/feed`): the services built for this area, reached as `deps.areas.<area>` (owned by the area's worker). */
export interface CollectionsFeedsArea extends AreaBag {
  /** Legacy `models/Collection.js` (A5.3 reads `getCollectionExpandedById`). */
  collections: CollectionService
}

export function createCollectionsFeedsArea(base: BaseDeps): CollectionsFeedsArea {
  return { collections: new CollectionService({ db: base.db }) }
}
