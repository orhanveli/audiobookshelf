import type { AppConfig } from '../config'
import type { Db } from '../db'
import type { AppDeps } from '../deps'
import type { Plan3Ports } from '../ports'
import type { FilterDataCache } from '../services/filter-data-cache'
import type { LibraryItemService } from '../services/library-items'
import type { LibraryService } from '../services/libraries'
import type { SettingsService } from '../services/settings'
import type { TokenService } from '../services/tokens'
import type { UserService } from '../services/users'

/** What every Plan 3 service constructor takes first. */
export interface PortContext {
  config: AppConfig
  db: Db
  settings: SettingsService
  users: UserService
  libraries: LibraryService
  libraryItems: LibraryItemService
  tokens: TokenService
  filterData: FilterDataCache
  /** The other ports (`ports().scan`, …). Read at call time only. */
  ports(): Plan3Ports
  /** The composed deps (`deps().areas.<area>`, `deps().shares`, `deps().feeds`). Throws `Error('deps read before buildDeps finished')` if read before composition ends: never read in a constructor. */
  deps(): AppDeps
}
