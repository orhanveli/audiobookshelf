import type { BaseDeps } from '../deps'
import { LibraryBrowseService } from '../services/libraries/browse'
import { LibraryItemListService } from '../services/libraries/items'
import { PersonalizedService } from '../services/libraries/personalized'
import { LibraryStatsService } from '../services/libraries/stats'
import { LibraryWritesService } from '../services/libraries/writes'
import type { AreaBag } from '.'

/** A1 libraries: the services built for this area, reached as `deps.areas.<area>` (owned by the area's worker). */
export interface LibrariesArea extends AreaBag {
  /** `GET /libraries/:id/items` (legacy `getByFilterAndSort`, `handleCollapseSubseries`). */
  items: LibraryItemListService
  /** Filter data, stats and search (`filterdata`, `stats`, `search`, `include=stats|filterdata`). */
  stats: LibraryStatsService
  /** `/personalized` (legacy `getPersonalizedShelves`). */
  personalized: PersonalizedService
  /** `/series`, `/series/:seriesId`, `/authors`, `/narrators`, `/recent-episodes`. */
  browse: LibraryBrowseService
  /** Library create, update, delete, reorder, issues, narrators, scan, metadata files, podcast titles. */
  writes: LibraryWritesService
}

export function createLibrariesArea(base: BaseDeps): LibrariesArea {
  return {
    items: new LibraryItemListService({ db: base.db, settings: base.settings, shares: base.shares }),
    personalized: new PersonalizedService({ db: base.db, settings: base.settings, shares: base.shares }),
    browse: new LibraryBrowseService({ db: base.db, settings: base.settings, feeds: base.feeds }),
    writes: new LibraryWritesService({ db: base.db, libraries: base.libraries, ports: base.ports, filterData: base.filterData, libraryItems: base.libraryItems }),
    // `supportsUnaccent` is legacy's `Database.supportsUnaccent`: the nunicode extension is loaded.
    stats: new LibraryStatsService({ db: base.db, filterData: base.filterData, supportsUnaccent: !!base.config.nusqlite3Path })
  }
}
