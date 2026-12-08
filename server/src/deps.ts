import type { Database } from 'bun:sqlite'
import type { AppConfig } from './config'
import type { Db } from './db'
import type { LibraryService } from './services/libraries'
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
  tokens: TokenService
}
