import type { BaseDeps } from '../deps'
import type { AreaBag } from '.'

/** A5 collections, playlists and RSS feeds (`/feed`): the services built for this area, reached as `deps.areas.<area>` (owned by the area's worker). */
export interface CollectionsFeedsArea extends AreaBag {}

export function createCollectionsFeedsArea(_base: BaseDeps): CollectionsFeedsArea {
  return {}
}
