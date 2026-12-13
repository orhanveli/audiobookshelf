import type { BaseDeps } from '../deps'
import { AdminSettingsService } from '../services/admin/settings'
import { TagsGenresService } from '../services/admin/tags-genres'
import type { AreaBag } from '.'

/** A8 admin (settings, tags/genres, logger, backups, filesystem, notifications, emails, stats, tools, tasks): the services built for this area, reached as `deps.areas.<area>` (owned by the area's worker). */
export interface AdminArea extends AreaBag {
  /** Legacy `MiscController.updateServerSettings` / `updateSortingPrefixes` writes. */
  settings: AdminSettingsService
  /** Legacy `MiscController` tag and genre routes. */
  tagsGenres: TagsGenresService
}

export function createAdminArea(base: BaseDeps): AdminArea {
  return {
    settings: new AdminSettingsService({ db: base.db, settings: base.settings, ports: base.ports }),
    tagsGenres: new TagsGenresService({ db: base.db, libraryItems: base.libraryItems, filterData: base.filterData, ports: base.ports })
  }
}
