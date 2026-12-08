import { and, eq } from 'drizzle-orm'
import type { Db } from '../../db'
import { books, libraryItems, mediaProgresses, podcastEpisodes, podcasts, type UserRow } from '../../db/schema'
import { checkCanAccessLibraryItem } from '../../auth/item-access'
import { formatSequelizeDate } from '../../db/types'
import { logger } from '../../lib/logger'
import type { MediaProgressRow } from '../../serializers/media-progress'

/** A progress update body as clients send it (legacy `ProgressUpdatePayload`); any JSON, read like legacy reads it. */
export type ProgressPayload = Record<string, any>
export type ProgressResult = { error: string; statusCode: number } | { mediaProgress: MediaProgressRow }

/** Legacy `utils.isNullOrNaN`. */
const isNullOrNaN = (value: unknown) => value === null || isNaN(value as number)
/** An id from the body as SQL can bind it: a string or number matches like legacy's `findByPk`; anything else finds nothing. */
const idOf = (value: unknown): string | null => (typeof value === 'string' || typeof value === 'number' ? String(value) : null)

type AttrType = 'plain' | 'bool' | 'date'
/**
 * The `mediaProgress` model attributes Sequelize's `set(payload)` writes, and their sanitizer. `id` (primary key, already set)
 * and `createdAt`/`updatedAt` (read-only timestamps) are skipped by Sequelize. `userId` is also skipped here: legacy lets the
 * body move the row to another user, a security bug fixed on purpose (porting/users-auth.md).
 */
const ATTRS: Record<string, AttrType> = {
  mediaItemId: 'plain',
  mediaItemType: 'plain',
  duration: 'plain',
  currentTime: 'plain',
  isFinished: 'bool',
  hideFromContinueListening: 'bool',
  ebookLocation: 'plain',
  ebookProgress: 'plain',
  finishedAt: 'date',
  extraData: 'plain',
  podcastId: 'plain'
}

/** Sequelize `BOOLEAN._sanitize` / `DATE._sanitize`. */
function sanitize(type: AttrType, value: unknown): unknown {
  if (type === 'bool' && value !== null && value !== undefined) {
    if (typeof value === 'string') return value === 'true' ? true : value === 'false' ? false : value
    if (typeof value === 'number') return value === 1 ? true : value === 0 ? false : value
  }
  if (type === 'date' && !(value instanceof Date) && !!value) return new Date(value as string | number)
  return value
}

/** Sequelize's change test: `DATE._isChanged` for dates, lodash `isEqual` for the rest. */
function isChanged(type: AttrType, value: unknown, original: unknown): boolean {
  if (type === 'date') {
    if (original && !!value && (value === original || (value instanceof Date && original instanceof Date && value.getTime() === original.getTime()))) return false
    return !(!original && !value && original === value)
  }
  return !Bun.deepEquals(value, original)
}

/** A loaded `mediaProgress` instance: Sequelize's `dataValues` and `changed()` set, enough to port `applyProgressUpdate`. */
class ProgressInstance {
  readonly values: Record<string, any>
  readonly changedKeys = new Set<string>()

  constructor(row: MediaProgressRow) {
    this.values = { ...row, extraData: row.extraData ? structuredClone(row.extraData) : row.extraData }
  }

  set(key: string, value: unknown): void {
    const type = ATTRS[key]
    if (!type) return
    const next = sanitize(type, value)
    if (isChanged(type, next, this.values[key])) this.changedKeys.add(key)
    this.values[key] = next
  }

  /** Legacy `MediaProgress.progress` getter: from the times, not `extraData.progress`. */
  get progress(): number {
    if (!this.values.duration) return 0
    return Math.max(0, Math.min(this.values.currentTime / this.values.duration, 1))
  }
}

/** Legacy `User.createUpdateMediaProgressFromPayload`, `MediaProgress.applyProgressUpdate`, `removeById` and the continue-listening hide. */
export class ProgressService {
  constructor(private readonly deps: { db: Db }) {}

  /** The user's progress row for a media item, as legacy's scoped `include: mediaProgress` (`[0]`, table order). */
  private findProgress(userId: string, mediaItemId: string, mediaItemType: 'book' | 'podcastEpisode') {
    return this.deps.db
      .select()
      .from(mediaProgresses)
      .where(and(eq(mediaProgresses.mediaItemId, mediaItemId), eq(mediaProgresses.userId, userId), eq(mediaProgresses.mediaItemType, mediaItemType)))
      .limit(1)
      .get()
  }

  async createUpdateFromPayload(user: UserRow, progressPayload: ProgressPayload): Promise<ProgressResult> {
    const { db } = this.deps
    let mediaProgress: MediaProgressRow | undefined
    let mediaItemId: string
    let podcastId: string | null = null
    if (progressPayload.episodeId) {
      const episodeId = idOf(progressPayload.episodeId)
      const episode = episodeId ? db.select({ id: podcastEpisodes.id, podcastId: podcastEpisodes.podcastId }).from(podcastEpisodes).where(eq(podcastEpisodes.id, episodeId)).get() : undefined
      if (!episode) {
        logger.error(`[User] createUpdateMediaProgress: episode ${progressPayload.episodeId} not found`)
        return { error: 'Episode not found', statusCode: 404 }
      }
      const podcast = episode.podcastId ? db.select({ id: podcasts.id, explicit: podcasts.explicit, tags: podcasts.tags }).from(podcasts).where(eq(podcasts.id, episode.podcastId)).get() : undefined
      const item = podcast
        ? db.select({ id: libraryItems.id, libraryId: libraryItems.libraryId }).from(libraryItems).where(and(eq(libraryItems.mediaId, podcast.id), eq(libraryItems.mediaType, 'podcast'))).get()
        : undefined
      if (!item) {
        logger.error(`[User] createUpdateMediaProgress: library item for episode ${progressPayload.episodeId} not found`)
        return { error: 'Library item not found', statusCode: 404 }
      }
      if (progressPayload.libraryItemId && item.id !== progressPayload.libraryItemId) {
        logger.error(`[User] createUpdateMediaProgress: episode ${progressPayload.episodeId} does not belong to library item ${progressPayload.libraryItemId}`)
        return { error: 'Episode does not belong to library item', statusCode: 400 }
      }
      if (!checkCanAccessLibraryItem(user, { libraryId: item.libraryId, media: podcast! })) {
        logger.error(`[User] createUpdateMediaProgress: user "${user.username}" attempted to update progress for inaccessible library item "${item.id}"`)
        return { error: 'User does not have access to this library item', statusCode: 403 }
      }
      mediaItemId = episode.id
      mediaProgress = this.findProgress(user.id, episode.id, 'podcastEpisode')
      podcastId = episode.podcastId
    } else {
      const libraryItemId = idOf(progressPayload.libraryItemId)
      const item = libraryItemId
        ? db
            .select({ id: libraryItems.id, libraryId: libraryItems.libraryId, mediaType: libraryItems.mediaType, book: { id: books.id, explicit: books.explicit, tags: books.tags } })
            .from(libraryItems)
            .leftJoin(books, eq(books.id, libraryItems.mediaId))
            .where(eq(libraryItems.id, libraryItemId))
            .get()
        : undefined
      if (!item) {
        logger.error(`[User] createUpdateMediaProgress: library item ${progressPayload.libraryItemId} not found`)
        return { error: 'Library item not found', statusCode: 404 }
      } else if (item.mediaType !== 'book') {
        logger.error(`[User] createUpdateMediaProgress: library item ${progressPayload.libraryItemId} is not a book`)
        return { error: 'Library item is not a book', statusCode: 400 }
      } else if (!item.book || !checkCanAccessLibraryItem(user, { libraryId: item.libraryId, media: item.book })) {
        // Legacy reads the missing book unguarded and never answers; a book item without its book is refused here.
        logger.error(`[User] createUpdateMediaProgress: user "${user.username}" attempted to update progress for inaccessible library item "${item.id}"`)
        return { error: 'User does not have access to this library item', statusCode: 403 }
      }
      mediaItemId = item.book.id
      mediaProgress = this.findProgress(user.id, item.book.id, 'book')
    }

    if (mediaProgress) return { mediaProgress: await this.applyProgressUpdate(mediaProgress, progressPayload) }
    return { mediaProgress: this.create(user, mediaItemId, podcastId, progressPayload) }
  }

  /** The new-row branch of `createUpdateMediaProgressFromPayload` (Sequelize `create`: dates through `DATE._sanitize`). */
  private create(user: UserRow, mediaItemId: string, podcastId: string | null, p: ProgressPayload): MediaProgressRow {
    const now = new Date()
    const isFinished = !!p.isFinished
    const row = {
      id: crypto.randomUUID(),
      userId: user.id,
      mediaItemId,
      podcastId,
      mediaItemType: p.episodeId ? 'podcastEpisode' : 'book',
      duration: isNullOrNaN(p.duration) ? 0 : Number(p.duration),
      currentTime: isNullOrNaN(p.currentTime) ? 0 : Number(p.currentTime),
      isFinished,
      hideFromContinueListening: !!p.hideFromContinueListening,
      ebookLocation: p.ebookLocation || null,
      ebookProgress: isNullOrNaN(p.ebookProgress) ? 0 : Number(p.ebookProgress),
      finishedAt: isFinished ? (sanitize('date', p.finishedAt || null) as Date | null) || now : null,
      createdAt: (sanitize('date', p.createdAt || null) as Date | null) || now,
      updatedAt: now,
      extraData: { libraryItemId: p.libraryItemId, progress: isFinished ? 1 : isNullOrNaN(p.progress) ? 0 : Number(p.progress) }
    } as MediaProgressRow
    this.deps.db.transaction((tx) => tx.insert(mediaProgresses).values(row).run(), { behavior: 'immediate' })
    return row
  }

  /** Legacy `MediaProgress.applyProgressUpdate`. Mutates `progressPayload` (`delete finishedAt` / `currentTime`) as legacy does. */
  private async applyProgressUpdate(row: MediaProgressRow, progressPayload: ProgressPayload): Promise<MediaProgressRow> {
    const mp = new ProgressInstance(row)
    const v = mp.values
    if (!v.extraData) mp.set('extraData', {})
    if (progressPayload.isFinished !== undefined) {
      if (progressPayload.isFinished && !v.isFinished) {
        mp.set('finishedAt', progressPayload.finishedAt || Date.now())
        v.extraData.progress = 1
        mp.changedKeys.add('extraData')
        delete progressPayload.finishedAt
      } else if (!progressPayload.isFinished && v.isFinished) {
        mp.set('finishedAt', null)
        v.extraData.progress = 0
        mp.set('currentTime', 0)
        mp.changedKeys.add('extraData')
        delete progressPayload.finishedAt
        delete progressPayload.currentTime
      }
    } else if (!isNaN(progressPayload.progress) && progressPayload.progress !== mp.progress) {
      v.extraData.progress = Math.min(1, Math.max(0, progressPayload.progress))
      mp.changedKeys.add('extraData')
    }

    for (const key in progressPayload) mp.set(key, progressPayload[key])

    // Reset hideFromContinueListening if the progress has changed
    if (mp.changedKeys.has('currentTime') && !progressPayload.hideFromContinueListening) mp.set('hideFromContinueListening', false)

    const timeRemaining = v.duration - v.currentTime
    let shouldMarkAsFinished = false
    if (v.duration) {
      if (!isNullOrNaN(progressPayload.markAsFinishedPercentComplete) && progressPayload.markAsFinishedPercentComplete > 0) {
        const markAsFinishedPercentComplete = Number(progressPayload.markAsFinishedPercentComplete) / 100
        shouldMarkAsFinished = markAsFinishedPercentComplete < mp.progress
        if (shouldMarkAsFinished) logger.info(`[MediaProgress] Marking media progress as finished because progress (${mp.progress}) is greater than ${markAsFinishedPercentComplete} (media item ${v.mediaItemId})`)
      } else {
        const markAsFinishedTimeRemaining = isNullOrNaN(progressPayload.markAsFinishedTimeRemaining) ? 10 : Number(progressPayload.markAsFinishedTimeRemaining)
        shouldMarkAsFinished = timeRemaining < markAsFinishedTimeRemaining
        if (shouldMarkAsFinished) logger.info(`[MediaProgress] Marking media progress as finished because time remaining (${timeRemaining}) is less than ${markAsFinishedTimeRemaining} seconds (media item ${v.mediaItemId})`)
      }
    }

    if (!v.isFinished && shouldMarkAsFinished) {
      mp.set('isFinished', true)
      mp.set('finishedAt', v.finishedAt || Date.now())
      v.extraData.progress = 1
      mp.changedKeys.add('extraData')
    } else if (v.isFinished && mp.changedKeys.has('currentTime') && !shouldMarkAsFinished) {
      mp.set('isFinished', false)
      mp.set('finishedAt', null)
    }

    // Sequelize `save()`: only the changed attributes, plus updatedAt; nothing when none changed.
    if (mp.changedKeys.size) {
      v.updatedAt = new Date()
      const changes = Object.fromEntries([...mp.changedKeys].map((key) => [key, v[key]]))
      this.deps.db.transaction((tx) => tx.update(mediaProgresses).set({ ...changes, updatedAt: v.updatedAt }).where(eq(mediaProgresses.id, row.id)).run(), { behavior: 'immediate' })
    }

    // For local sync
    if (progressPayload.lastUpdate) {
      const lastUpdate = new Date(progressPayload.lastUpdate)
      if (isNaN(lastUpdate.valueOf())) {
        logger.warn(`[MediaProgress] Invalid date provided for lastUpdate: ${progressPayload.lastUpdate} (media item ${v.mediaItemId})`)
      } else {
        logger.info(`[MediaProgress] Manually setting updatedAt to '${formatSequelizeDate(lastUpdate)}' (media item ${v.mediaItemId})`)
        v.updatedAt = lastUpdate
        this.deps.db.transaction((tx) => tx.update(mediaProgresses).set({ updatedAt: lastUpdate }).where(eq(mediaProgresses.id, row.id)).run(), { behavior: 'immediate' })
      }
    }
    return v as MediaProgressRow
  }

  /** Legacy `MediaProgress.removeById`. */
  remove(id: string): void {
    this.deps.db.transaction((tx) => tx.delete(mediaProgresses).where(eq(mediaProgresses.id, id)).run(), { behavior: 'immediate' })
  }

  /** `mediaProgress.hideFromContinueListening = true; save()`. */
  hideFromContinueListening(id: string): void {
    this.deps.db.transaction((tx) => tx.update(mediaProgresses).set({ hideFromContinueListening: true, updatedAt: new Date() }).where(eq(mediaProgresses.id, id)).run(), { behavior: 'immediate' })
  }
}

