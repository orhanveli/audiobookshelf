import { and, eq } from 'drizzle-orm'
import { checkCanAccessLibraryItem } from '../auth/item-access'
import type { Db } from '../db'
import type { MediaProgressExtraData } from '../db/json-types'
import { books, libraryItems, mediaProgresses, podcastEpisodes, podcasts, type UserRow } from '../db/schema'
import { formatSequelizeDate, parseSequelizeBool } from '../db/types'
import { logger } from '../lib/logger'
import { isNullOrNaN } from '../lib/legacy-utils'
import type { MediaProgressRow } from '../serializers/media-progress'

// Legacy `User.createUpdateMediaProgressFromPayload` (`models/User.js:730`) and `MediaProgress.applyProgressUpdate`
// (`models/MediaProgress.js:190`), shared by every route that writes progress (session sync, local session sync, `/me/progress`).

export type ProgressResult = { mediaProgress: MediaProgressRow } | { error: string; statusCode: number }

/**
 * The columns a payload may write on an existing row (P2-R20). Legacy's `set(payload)` writes any attribute the body names
 * (`userId`, `mediaItemId`, `extraData`, ...): a mass assignment, fixed here (deviations row in `porting/playback.md`).
 */
const SETTABLE = ['duration', 'currentTime', 'isFinished', 'hideFromContinueListening', 'ebookLocation', 'ebookProgress', 'finishedAt'] as const
type Column = (typeof SETTABLE)[number] | 'extraData'

/** Legacy `user.getMediaProgress(mediaItemId)`: the user's progress row for a book or episode id. */
export async function findMediaProgress(db: Db, userId: string, mediaItemId: string): Promise<MediaProgressRow | null> {
  const [row] = await db.select().from(mediaProgresses).where(and(eq(mediaProgresses.userId, userId), eq(mediaProgresses.mediaItemId, mediaItemId))).limit(1)
  return row ?? null
}

/** Legacy `MediaProgress.progress` getter. */
const progressOf = (mp: { duration?: unknown; currentTime?: unknown }) => (mp.duration ? Math.max(0, Math.min((mp.currentTime as number) / (mp.duration as number), 1)) : 0)

/** Sequelize date input (a Date, epoch ms or a date string) as a Date. */
const toDate = (value: unknown): Date => (value instanceof Date ? value : new Date(value as string | number))

/** An id from the body as SQL can bind it: a string or number matches like legacy's `findByPk`; anything else finds nothing (porting/users-auth.md). */
const idOf = (value: unknown): string | null => (typeof value === 'string' || typeof value === 'number' ? String(value) : null)

const BOOLEAN_COLUMNS = new Set<string>(['isFinished', 'hideFromContinueListening'])

/** Sequelize `BOOLEAN._sanitize` / `DATE._sanitize`, as `set()` applies them. */
function sanitize(key: Column, value: unknown): unknown {
  if (BOOLEAN_COLUMNS.has(key) && value !== null && value !== undefined) return parseSequelizeBool(value)
  if (key === 'finishedAt' && !(value instanceof Date) && !!value) return new Date(value as string | number)
  return value
}

/** Sequelize's change test: `DATE._isChanged` for `finishedAt`, lodash `isEqual` for the rest. */
function isChanged(key: Column, value: unknown, original: unknown): boolean {
  if (key === 'finishedAt') {
    if (original && !!value && (value === original || (value instanceof Date && original instanceof Date && value.getTime() === original.getTime()))) return false
    return !(!original && !value && original === value)
  }
  // `===` first: lodash `isEqual(0, -0)` is true, `Bun.deepEquals(0, -0)` is not.
  // Not lodash-exact for nested values ([0] vs [-0], {a: undefined} vs {}): unreachable, stored originals are scalars or null.
  return !(value === original || Bun.deepEquals(value, original))
}

/** The time a client says the progress is from (local sync), for `updatedAt`; null without a valid one. */
function lastUpdateOf(payload: Record<string, unknown>, mediaItemId: string): Date | null {
  if (!payload.lastUpdate) return null
  const lastUpdate = toDate(payload.lastUpdate)
  if (Number.isNaN(lastUpdate.valueOf())) {
    logger.warn(`[MediaProgress] Invalid date provided for lastUpdate: ${payload.lastUpdate} (media item ${mediaItemId})`)
    return null
  }
  logger.info(`[MediaProgress] Manually setting updatedAt to '${formatSequelizeDate(lastUpdate)}' (media item ${mediaItemId})`)
  return lastUpdate
}

/** Legacy `MediaProgress.applyProgressUpdate`. */
async function applyProgressUpdate(db: Db, current: MediaProgressRow, progressPayload: Record<string, unknown>): Promise<MediaProgressRow> {
  const payload = { ...progressPayload }
  const mp: Record<string, any> = { ...current } // Sequelize instance: any payload value may land in an attribute
  const changed = new Set<Column>()
  // Sequelize `set()`: the type's sanitizer, then its change test.
  const set = (key: Column, value: unknown) => {
    const next = sanitize(key, value)
    if (isChanged(key, next, mp[key])) changed.add(key)
    mp[key] = next
  }
  const extraData: MediaProgressExtraData = { ...(mp.extraData ?? {}) }
  if (!mp.extraData) set('extraData', extraData)
  else mp.extraData = extraData

  // Un-finished at a position the client sent (upstream #5844): kept, and not finished again by this request.
  let unfinishedAtPosition = false
  if (payload.isFinished !== undefined) {
    if (payload.isFinished && !mp.isFinished) {
      set('finishedAt', payload.finishedAt || Date.now())
      extraData.progress = 1
      changed.add('extraData')
      delete payload.finishedAt
    } else if (!payload.isFinished && mp.isFinished) {
      set('finishedAt', null)
      extraData.progress = 0
      changed.add('extraData')
      delete payload.finishedAt
      if (isNullOrNaN(payload.currentTime)) {
        set('currentTime', 0)
        delete payload.currentTime
      } else {
        unfinishedAtPosition = true
        changed.add('currentTime') // also when it equals the stored one: the item shows in continue listening again
      }
    }
  } else if (!isNullOrNaN(payload.progress) && payload.progress !== progressOf(mp)) {
    // Old model stored progress on object
    extraData.progress = Math.min(1, Math.max(0, payload.progress as number))
    changed.add('extraData')
  }

  for (const key of SETTABLE) if (Object.hasOwn(payload, key)) set(key, payload[key])

  // Reset hideFromContinueListening if the progress has changed
  if (changed.has('currentTime') && !payload.hideFromContinueListening) set('hideFromContinueListening', false)

  const duration = mp.duration as number
  const currentTime = mp.currentTime as number
  const timeRemaining = duration - currentTime

  // Check if progress is far enough to mark as finished
  //   - If markAsFinishedPercentComplete is provided, use that otherwise use markAsFinishedTimeRemaining (default 10 seconds)
  let shouldMarkAsFinished = false
  if (duration && !unfinishedAtPosition) {
    if (!isNullOrNaN(payload.markAsFinishedPercentComplete) && (payload.markAsFinishedPercentComplete as number) > 0) {
      const markAsFinishedPercentComplete = Number(payload.markAsFinishedPercentComplete) / 100
      shouldMarkAsFinished = markAsFinishedPercentComplete <= progressOf(mp)
      if (shouldMarkAsFinished) {
        logger.info(`[MediaProgress] Marking media progress as finished because progress (${progressOf(mp)}) is at least ${markAsFinishedPercentComplete} (media item ${mp.mediaItemId})`)
      }
    } else {
      const markAsFinishedTimeRemaining = isNullOrNaN(payload.markAsFinishedTimeRemaining) ? 10 : Number(payload.markAsFinishedTimeRemaining)
      shouldMarkAsFinished = timeRemaining < markAsFinishedTimeRemaining
      if (shouldMarkAsFinished) {
        logger.info(`[MediaProgress] Marking media progress as finished because time remaining (${timeRemaining}) is less than ${markAsFinishedTimeRemaining} seconds (media item ${mp.mediaItemId})`)
      }
    }
  }

  if (!mp.isFinished && shouldMarkAsFinished) {
    set('isFinished', true)
    set('finishedAt', mp.finishedAt || Date.now())
    extraData.progress = 1
    changed.add('extraData')
  } else if (mp.isFinished && changed.has('currentTime') && !shouldMarkAsFinished) {
    set('isFinished', false)
    set('finishedAt', null)
  }

  // A new position without a percentage of the client's own (legacy ignores one next to `isFinished`): computed, so it is never stale (upstream #5468).
  const progressSent = payload.isFinished === undefined && !isNullOrNaN(payload.progress)
  if (!progressSent && changed.has('currentTime') && !isNullOrNaN(currentTime) && duration > 0 && !mp.isFinished) {
    extraData.progress = progressOf(mp)
    changed.add('extraData')
  }

  // Sequelize `save()`: nothing changed, no query (and no new updatedAt).
  if (changed.size) {
    const values: Record<string, unknown> = { updatedAt: new Date() }
    for (const key of changed) {
      const value = mp[key] ?? null
      values[key] = key === 'finishedAt' && value !== null ? toDate(value) : value
    }
    db.transaction((tx) => tx.update(mediaProgresses).set(values).where(eq(mediaProgresses.id, mp.id)).run(), { behavior: 'immediate' })
  }

  // For local sync
  const lastUpdate = lastUpdateOf(payload, mp.mediaItemId)
  if (lastUpdate) db.transaction((tx) => tx.update(mediaProgresses).set({ updatedAt: lastUpdate }).where(eq(mediaProgresses.id, mp.id)).run(), { behavior: 'immediate' })
  const [saved] = await db.select().from(mediaProgresses).where(eq(mediaProgresses.id, mp.id))
  return saved!
}

/** Legacy `User.createUpdateMediaProgressFromPayload`: checks the item and the user's access, then updates or creates the progress row. */
export async function createUpdateMediaProgress(db: Db, user: UserRow, progressPayload: Record<string, unknown>): Promise<ProgressResult> {
  let mediaProgress: MediaProgressRow | undefined
  let mediaItemId: string
  let podcastId: string | null = null
  const episodeId = progressPayload.episodeId ? idOf(progressPayload.episodeId) : undefined
  if (progressPayload.episodeId) {
    const [episode] = await db
      .select({ id: podcastEpisodes.id, podcastId: podcastEpisodes.podcastId, explicit: podcasts.explicit, tags: podcasts.tags, libraryItemId: libraryItems.id, libraryId: libraryItems.libraryId })
      .from(podcastEpisodes)
      .leftJoin(podcasts, eq(podcasts.id, podcastEpisodes.podcastId))
      .leftJoin(libraryItems, eq(libraryItems.mediaId, podcasts.id))
      .where(eq(podcastEpisodes.id, episodeId ?? ''))
      .limit(1)
    if (!episode) {
      logger.error(`[User] createUpdateMediaProgress: episode ${progressPayload.episodeId} not found`)
      return { error: 'Episode not found', statusCode: 404 }
    }
    if (!episode.libraryItemId) {
      logger.error(`[User] createUpdateMediaProgress: library item for episode ${progressPayload.episodeId} not found`)
      return { error: 'Library item not found', statusCode: 404 }
    }
    if (progressPayload.libraryItemId && episode.libraryItemId !== progressPayload.libraryItemId) {
      logger.error(`[User] createUpdateMediaProgress: episode ${progressPayload.episodeId} does not belong to library item ${progressPayload.libraryItemId}`)
      return { error: 'Episode does not belong to library item', statusCode: 400 }
    }
    if (!checkCanAccessLibraryItem(user, { libraryId: episode.libraryId, media: { explicit: episode.explicit, tags: episode.tags } })) {
      logger.error(`[User] createUpdateMediaProgress: user "${user.username}" attempted to update progress for inaccessible library item "${episode.libraryItemId}"`)
      return { error: 'User does not have access to this library item', statusCode: 403 }
    }
    mediaItemId = episode.id
    podcastId = episode.podcastId
    ;[mediaProgress] = await db
      .select()
      .from(mediaProgresses)
      .where(and(eq(mediaProgresses.mediaItemId, mediaItemId), eq(mediaProgresses.mediaItemType, 'podcastEpisode'), eq(mediaProgresses.userId, user.id)))
      .limit(1)
  } else {
    const [item] = await db
      .select({ id: libraryItems.id, libraryId: libraryItems.libraryId, mediaType: libraryItems.mediaType, bookId: books.id, explicit: books.explicit, tags: books.tags })
      .from(libraryItems)
      .leftJoin(books, eq(books.id, libraryItems.mediaId))
      .where(eq(libraryItems.id, idOf(progressPayload.libraryItemId) ?? ''))
      .limit(1)
    if (!item) {
      logger.error(`[User] createUpdateMediaProgress: library item ${progressPayload.libraryItemId} not found`)
      return { error: 'Library item not found', statusCode: 404 }
    } else if (item.mediaType !== 'book') {
      logger.error(`[User] createUpdateMediaProgress: library item ${progressPayload.libraryItemId} is not a book`)
      return { error: 'Library item is not a book', statusCode: 400 }
    } else if (!item.bookId || !checkCanAccessLibraryItem(user, { libraryId: item.libraryId, media: { explicit: item.explicit, tags: item.tags } })) {
      // A book item without its book row: legacy reads it unguarded, the async handler throws and `unhandledRejection` exits the process; refused here (porting/users-auth.md).
      logger.error(`[User] createUpdateMediaProgress: user "${user.username}" attempted to update progress for inaccessible library item "${item.id}"`)
      return { error: 'User does not have access to this library item', statusCode: 403 }
    }
    mediaItemId = item.bookId
    ;[mediaProgress] = await db
      .select()
      .from(mediaProgresses)
      .where(and(eq(mediaProgresses.mediaItemId, mediaItemId), eq(mediaProgresses.mediaItemType, 'book'), eq(mediaProgresses.userId, user.id)))
      .limit(1)
  }

  if (mediaProgress) return { mediaProgress: await applyProgressUpdate(db, mediaProgress, progressPayload) }

  const p = progressPayload
  const isFinished = !!p.isFinished
  const now = new Date()
  const position = { duration: isNullOrNaN(p.duration) ? 0 : Number(p.duration), currentTime: isNullOrNaN(p.currentTime) ? 0 : Number(p.currentTime) }
  const row: MediaProgressRow = {
    id: crypto.randomUUID(),
    userId: user.id,
    mediaItemId,
    podcastId,
    mediaItemType: progressPayload.episodeId ? 'podcastEpisode' : 'book',
    ...position,
    isFinished,
    hideFromContinueListening: !!p.hideFromContinueListening,
    ebookLocation: (p.ebookLocation as string) || null,
    ebookProgress: isNullOrNaN(p.ebookProgress) ? 0 : Number(p.ebookProgress),
    finishedAt: isFinished ? (p.finishedAt ? toDate(p.finishedAt) : now) : null,
    createdAt: now, // legacy takes `createdAt` from the body (P2-R20: ignored)
    updatedAt: now,
    // Without a `progress` legacy stores 0; here it is the position's percentage (upstream #5468).
    // `libraryItemId` undefined (an episode payload without it) is dropped by JSON, as in legacy.
    extraData: { libraryItemId: p.libraryItemId as string, progress: isFinished ? 1 : isNullOrNaN(p.progress) ? progressOf(position) : Number(p.progress) }
  }
  // Looked up again under the write lock: a concurrent request may have created the row since the read above (upstream #3845).
  const existing = db.transaction(
    (tx) => {
      const found = tx
        .select()
        .from(mediaProgresses)
        .where(and(eq(mediaProgresses.mediaItemId, mediaItemId), eq(mediaProgresses.mediaItemType, row.mediaItemType!), eq(mediaProgresses.userId, user.id)))
        .get()
      if (!found) {
        row.updatedAt = lastUpdateOf(p, mediaItemId) ?? now // legacy ignores `lastUpdate` on a new row (upstream #5701)
        tx.insert(mediaProgresses).values(row).run()
      }
      return found
    },
    { behavior: 'immediate' }
  )
  if (!existing) return { mediaProgress: row }
  // As `syncLocalSession` checks for a row it saw: an older local sync never replaces a newer position.
  if (p.lastUpdate && toDate(p.lastUpdate).valueOf() < existing.updatedAt.valueOf()) return { mediaProgress: existing }
  return { mediaProgress: await applyProgressUpdate(db, existing, progressPayload) }
}
