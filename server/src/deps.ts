import type { Database } from 'bun:sqlite'
import type { AreaServices } from './areas'
import type { AppConfig } from './config'
import type { Db } from './db'
import type { Plan3Ports } from './ports'
import type { FeedCore } from './services/feed-core'
import type { FilterDataCache } from './services/filter-data-cache'
import type { LibraryItemService } from './services/library-items'
import type { LibraryService } from './services/libraries'
import type { ShareRegistry } from './services/share-registry'
import type { SettingsService } from './services/settings'
import type { TokenService } from './services/tokens'
import type { UserService } from './services/users'

/** What `composition.ts` builds and the HTTP layer receives. Lives outside `app.ts` so serializers can name it without importing the HTTP layer. */
export interface AppDeps {
  config: AppConfig
  db: Db
  sqlite: Database
  settings: SettingsService
  users: UserService
  libraries: LibraryService
  /** Legacy `LibraryItem` model: expanded loads, cover path, `saveMetadataFile`. */
  libraryItems: LibraryItemService
  tokens: TokenService
  /** The Plan 3 seam: no-op ports until Plan 3 replaces them. */
  ports: Plan3Ports
  /** Legacy `RssFeedManager` lookups and closing. */
  feeds: FeedCore
  /** Legacy `ShareManager`: open media item shares and share playback sessions. */
  shares: ShareRegistry
  /** Legacy `Database.libraryFilterData`. */
  filterData: FilterDataCache
  /** Every Plan 2 area's service bag (`areas/index.ts`). */
  areas: AreaServices
}

/** What an area's bag factory receives: everything but the bags themselves. */
export type BaseDeps = Omit<AppDeps, 'areas'>
