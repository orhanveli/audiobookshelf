import { asc, eq, sql } from 'drizzle-orm'
import type { AppDeps } from '../deps'
import type { EreaderDevice } from '../db/json-types'
import { libraries, mediaProgresses, type UserRow } from '../db/schema'
import { canAccessLibrary } from '../auth/library-access'
import { mediaProgressToOldJSON, type MediaProgressRow } from './media-progress'

type Json = Record<string, any>

// ServerSettings.toJSONForBrowser drops these.
const HIDDEN_SETTINGS = ['tokenSecret', 'authOpenIDClientID', 'authOpenIDClientSecret', 'authOpenIDMobileRedirectURIs', 'authOpenIDGroupClaim', 'authOpenIDAdvancedPermsClaim'] as const

/** Legacy `ServerSettings.toJSONForBrowser()`: the settings without the secrets, plus the host time zone. */
export function serverSettingsToJSONForBrowser(settings: object): Json {
  const json: Json = { ...settings }
  for (const key of HIDDEN_SETTINGS) delete json[key]
  json.timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  return json
}

/**
 * Legacy `User.toOldJSONForBrowser(hideRootToken, minimal)`. `progress` stands for the user's loaded `mediaProgresses`
 * (`loadUserMediaProgress`); minimal drops `mediaProgress` and `bookmarks`.
 */
export function userToOldJSONForBrowser(user: UserRow & { isOldToken?: boolean }, progress: MediaProgressRow[], hideRootToken = false, minimal = false) {
  const extra = user.extraData ?? {}
  const { librariesAccessible = [], itemTagsSelected = [], ...perms } = user.permissions ?? {}
  const bookmarks = user.bookmarks
  const json: Json = {
    id: user.id,
    username: user.username,
    email: user.email,
    type: user.type,
    token: user.type === 'root' && hideRootToken ? '' : user.token,
    isOldToken: user.isOldToken,
    mediaProgress: progress.map(mediaProgressToOldJSON),
    seriesHideFromContinueListening: [...(extra.seriesHideFromContinueListening || [])],
    bookmarks: Array.isArray(bookmarks) ? bookmarks.map((b) => ({ ...b })) : [],
    isActive: user.isActive,
    isLocked: user.isLocked,
    lastSeen: user.lastSeen?.valueOf() || null,
    createdAt: user.createdAt.valueOf(),
    permissions: perms,
    librariesAccessible: [...librariesAccessible],
    itemTagsSelected: [...itemTagsSelected],
    hasOpenIDLink: !!extra.authOpenIDSub
  }
  if (minimal) {
    delete json.mediaProgress
    delete json.bookmarks
  }
  return json
}

/**
 * The minimal user legacy sends next to playback sessions: `{ id, username }` (`SessionController.getAllWithUserData`'s
 * `user` include, `User.getMinifiedUserObjects` for `/sessions/open`). Legacy has no `User.toOldJSONMinimal`.
 */
export const userToOldJSONMinimal = (user: UserRow): { id: string; username: string | null } => ({ id: user.id, username: user.username })

/** Legacy `EmailSettings.checkUserCanAccessDevice`. */
export function canUseDevice(device: EreaderDevice, user: UserRow): boolean {
  const adminOrUp = user.type === 'root' || user.type === 'admin'
  const availability = device.availabilityOption || 'adminOrUp'
  if (availability === 'adminOrUp' && adminOrUp) return true
  if (availability === 'userOrUp' && (adminOrUp || user.type === 'user')) return true
  if (availability === 'guestOrUp') return true
  if (availability === 'specificUsers') return (device.users || []).includes(user.id)
  return false
}

/**
 * The user's progress rows, as legacy's `req.user.mediaProgresses`. Legacy's `include: mediaProgress` has no ORDER BY: its order is
 * planner-dependent (rowid after ANALYZE on unselective data, index order otherwise). We fix index order on purpose:
 * media_progresses_user_item_finished_time (userId, mediaItemId, isFinished, currentTime), then rowid (porting/users-auth.md, M2).
 */
export function loadUserMediaProgress({ db }: Pick<AppDeps, 'db'>, userId: string): Promise<MediaProgressRow[]> {
  return db
    .select()
    .from(mediaProgresses)
    .where(eq(mediaProgresses.userId, userId))
    .orderBy(asc(mediaProgresses.mediaItemId), asc(mediaProgresses.isFinished), asc(mediaProgresses.currentTime), sql`rowid`)
}

/**
 * Legacy `Auth.getUserLoginResponsePayload`: what /login and /auth/refresh send. The caller then adds
 * `user.refreshToken` and `user.accessToken` (in the order legacy does, which differs between the two routes).
 */
export async function userLoginResponse(user: UserRow & { isOldToken?: boolean }, deps: AppDeps): Promise<{ user: Json; userDefaultLibraryId: string | null; serverSettings: Json; ereaderDevices: EreaderDevice[]; Source: string }> {
  const { db, config, settings: serverSettings } = deps
  const libraryIds = (await db.select({ id: libraries.id }).from(libraries).orderBy(asc(libraries.displayOrder))).map((l) => l.id)
  const progress = await loadUserMediaProgress(deps, user.id)
  const devices = (await serverSettings.getEmailSettings()).ereaderDevices

  return {
    user: userToOldJSONForBrowser(user, progress),
    userDefaultLibraryId: libraryIds.find((id) => canAccessLibrary(user, id)) ?? null,
    serverSettings: serverSettingsToJSONForBrowser(serverSettings.serverSettings),
    ereaderDevices: devices.filter((d) => canUseDevice(d, user)),
    Source: config.source
  }
}
