import { asc, eq, sql } from 'drizzle-orm'
import type { AppDeps } from '../deps'
import type { EreaderDevice } from '../db/json-types'
import { libraries, mediaProgresses, type UserRow } from '../db/schema'
import { canAccessLibrary } from '../auth/library-access'

type Row<T> = T extends { $inferSelect: infer R } ? R : never
type Json = Record<string, any>

// ServerSettings.toJSONForBrowser drops these.
const HIDDEN_SETTINGS = ['tokenSecret', 'authOpenIDClientID', 'authOpenIDClientSecret', 'authOpenIDMobileRedirectURIs', 'authOpenIDGroupClaim', 'authOpenIDAdvancedPermsClaim'] as const

/** Legacy `MediaProgress.getOldMediaProgress`. */
function oldMediaProgress(mp: Row<typeof mediaProgresses>) {
  const extra = mp.extraData as Json | null
  return {
    id: mp.id,
    userId: mp.userId,
    libraryItemId: extra?.libraryItemId || null,
    episodeId: mp.mediaItemType === 'podcastEpisode' ? mp.mediaItemId : null,
    mediaItemId: mp.mediaItemId,
    mediaItemType: mp.mediaItemType,
    duration: mp.duration,
    progress: extra?.progress || 0,
    currentTime: mp.currentTime,
    isFinished: !!mp.isFinished,
    hideFromContinueListening: !!mp.hideFromContinueListening,
    ebookLocation: mp.ebookLocation,
    ebookProgress: mp.ebookProgress,
    lastUpdate: mp.updatedAt.valueOf(),
    startedAt: mp.createdAt.valueOf(),
    finishedAt: mp.finishedAt?.valueOf() || null
  }
}

/** Legacy `User.toOldJSONForBrowser()` (no root-token hiding, not minimal). */
export function oldUserJson(user: UserRow & { isOldToken?: boolean }, progress: Row<typeof mediaProgresses>[]) {
  const extra = user.extraData ?? {}
  const { librariesAccessible = [], itemTagsSelected = [], ...perms } = user.permissions ?? {}
  const bookmarks = user.bookmarks
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    type: user.type,
    token: user.token,
    isOldToken: user.isOldToken,
    mediaProgress: progress.map(oldMediaProgress),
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
  } as Json
}

/** Legacy `EmailSettings.checkUserCanAccessDevice`. */
function canUseDevice(device: EreaderDevice, user: UserRow): boolean {
  const adminOrUp = user.type === 'root' || user.type === 'admin'
  const availability = device.availabilityOption || 'adminOrUp'
  if (availability === 'adminOrUp' && adminOrUp) return true
  if (availability === 'userOrUp' && (adminOrUp || user.type === 'user')) return true
  if (availability === 'guestOrUp') return true
  if (availability === 'specificUsers') return (device.users || []).includes(user.id)
  return false
}

/**
 * Legacy `Auth.getUserLoginResponsePayload`: what /login and /auth/refresh send. The caller then adds
 * `user.refreshToken` and `user.accessToken` (in the order legacy does, which differs between the two routes).
 */
export async function userLoginResponse(user: UserRow & { isOldToken?: boolean }, deps: AppDeps): Promise<{ user: Json; userDefaultLibraryId: string | null; serverSettings: Json; ereaderDevices: EreaderDevice[]; Source: string }> {
  const { db, config, settings: serverSettings } = deps
  const libraryIds = (await db.select({ id: libraries.id }).from(libraries).orderBy(asc(libraries.displayOrder))).map((l) => l.id)
  // Legacy's `include: mediaProgress` has no ORDER BY: its order is planner-dependent (rowid after ANALYZE on unselective data,
  // index order otherwise). We fix index order on purpose: media_progresses_user_item_finished_time (userId, mediaItemId, isFinished, currentTime), then rowid.
  const progress = await db
    .select()
    .from(mediaProgresses)
    .where(eq(mediaProgresses.userId, user.id))
    .orderBy(asc(mediaProgresses.mediaItemId), asc(mediaProgresses.isFinished), asc(mediaProgresses.currentTime), sql`rowid`)
  const devices = ((await serverSettings.getEmailSettings())?.ereaderDevices ?? []).map((d) => ({ ...d }))

  const browserSettings: Json = { ...serverSettings.serverSettings }
  for (const key of HIDDEN_SETTINGS) delete browserSettings[key]
  browserSettings.timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

  return {
    user: oldUserJson(user, progress),
    userDefaultLibraryId: libraryIds.find((id) => canAccessLibrary(user, id)) ?? null,
    serverSettings: browserSettings,
    ereaderDevices: devices.filter((d) => canUseDevice(d, user)),
    Source: config.source
  }
}
