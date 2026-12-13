import type { BaseDeps } from '../deps'
import type { AreaBag } from '.'
import { MeService } from '../services/users-auth/me'
import { AccountService } from '../services/users-auth/account'
import { BookmarkService } from '../services/users-auth/bookmarks'
import { ProgressService } from '../services/users-auth/progress'
import { ListeningService, type ListeningStats } from '../services/users-auth/listening'
import { UserStatsQueries } from '../services/queries/user-stats'
import { UsersAdminService } from '../services/users-auth/users-admin'
import { ApiKeysService } from '../services/users-auth/api-keys'
import { AuthSettingsService } from '../services/users-auth/auth-settings'
import { OidcService } from '../services/users-auth/oidc'
import { userLoginResponse } from '../serializers/user'
import type { AppDeps } from '../deps'
import type { OpenPlaybackSession } from '../serializers/playback-session'

/** A3 users and auth (me, users, API keys, OIDC, auth settings): the services built for this area, reached as `deps.areas.<area>` (owned by the area's worker). */
export interface UsersAuthArea extends AreaBag {
  me: MeService
  listening: ListeningService
  progress: ProgressService
  bookmarks: BookmarkService
  account: AccountService
  usersAdmin: UsersAdminService
  apiKeys: ApiKeysService
  authSettings: AuthSettingsService
  oidc: OidcService
  // The two helpers below are the Produces surface for other areas (A8); this area's routes call `listening` directly.
  /** Legacy `ApiRouter.getUserListeningSessionsHelper`: the user's playback sessions, newest update first. */
  getUserListeningSessions(userId: string): Promise<OpenPlaybackSession[]>
  /** Legacy `ApiRouter.getUserListeningStatsHelpers`. */
  getUserListeningStats(userId: string): Promise<ListeningStats>
  /** Legacy `utils/queries/userStats.getStatsForYear`. */
  getStatsForYear(userId: string, year: number): ReturnType<UserStatsQueries['getStatsForYear']>
}

export function createUsersAuthArea(base: BaseDeps): UsersAuthArea {
  const listening = new ListeningService({ db: base.db })
  const userStats = new UserStatsQueries({ db: base.db })
  // `base` becomes the app's deps once the bags are built (composition.ts); the login response reads it at request time.
  const oidc = new OidcService({ ...base, loginResponse: (user) => userLoginResponse(user, base as AppDeps) })
  return {
    me: new MeService({ db: base.db, libraryItems: base.libraryItems }),
    progress: new ProgressService({ db: base.db }),
    bookmarks: new BookmarkService({ db: base.db }),
    account: new AccountService({ db: base.db, settings: base.settings }),
    listening,
    usersAdmin: new UsersAdminService({ db: base.db, tokens: base.tokens, listening }),
    apiKeys: new ApiKeysService({ db: base.db, tokens: base.tokens }),
    authSettings: new AuthSettingsService({ settings: base.settings, oidc }),
    oidc,
    getUserListeningSessions: (userId) => listening.getUserListeningSessions(userId),
    getUserListeningStats: (userId) => listening.getUserListeningStats(userId),
    getStatsForYear: (userId, year) => userStats.getStatsForYear(userId, year)
  }
}
