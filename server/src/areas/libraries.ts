import type { BaseDeps } from '../deps'
import { LibraryItemListService } from '../services/libraries/items'
import { LibraryStatsService } from '../services/libraries/stats'
import type { AreaBag } from '.'

/** A1 libraries: the services built for this area, reached as `deps.areas.<area>` (owned by the area's worker). */
export interface LibrariesArea extends AreaBag {
  /** `GET /libraries/:id/items` (legacy `getByFilterAndSort`, `handleCollapseSubseries`). */
  items: LibraryItemListService
  /** Filter data, stats and search (`filterdata`, `stats`, `search`, `include=stats|filterdata`). */
  stats: LibraryStatsService
}

export function createLibrariesArea(base: BaseDeps): LibrariesArea {
  return {
    items: new LibraryItemListService({ db: base.db, settings: base.settings, shares: base.shares }),
    // Legacy's `Database.supportsUnaccent`: the nunicode extension is loaded.
    stats: new LibraryStatsService({ db: base.db, filterData: base.filterData, supportsUnaccent: !!base.config.nusqlite3Path })
  }
}
