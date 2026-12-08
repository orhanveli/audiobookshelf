import type { BaseDeps } from '../deps'
import { LibraryItemListService } from '../services/libraries/items'
import type { AreaBag } from '.'

/** A1 libraries: the services built for this area, reached as `deps.areas.<area>` (owned by the area's worker). */
export interface LibrariesArea extends AreaBag {
  /** `GET /libraries/:id/items` (legacy `getByFilterAndSort`, `handleCollapseSubseries`). */
  items: LibraryItemListService
}

export function createLibrariesArea(base: BaseDeps): LibrariesArea {
  return { items: new LibraryItemListService({ db: base.db, settings: base.settings, shares: base.shares }) }
}
