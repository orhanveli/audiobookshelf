import type { BaseDeps } from '../deps'
import type { AreaBag } from '.'

/** A2 items (items, files, covers, authors, series, cache, upload): the services built for this area, reached as `deps.areas.<area>` (owned by the area's worker). */
export interface ItemsArea extends AreaBag {}

export function createItemsArea(_base: BaseDeps): ItemsArea {
  return {}
}
