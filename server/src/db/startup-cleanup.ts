// Legacy `Database.cleanDatabase` (`Database.js:680-816`) and its two expiry helpers (`:818-842`, `models/Session.js:41`,
// `models/ApiKey.js:141`), every step but the short-session one (Plan 2's `PlaybackSessionService.removeShortSessions`,
// P2-R11). Run once at start (WC4 `CronService.start()`) and after a backup restore (BN5), P3-R5, P3-R21.
import { and, eq, isNull, lt, sql } from 'drizzle-orm'
import { logger } from '../lib/logger'
import type { Db } from './index'
import { apiKeys, books, bookSeries, collectionBooks, libraryItems, mediaProgresses, playlistMediaItems, podcastEpisodes, podcasts, series, sessions } from './schema'

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]
type OrphanTable = typeof podcasts | typeof books | typeof libraryItems | typeof playlistMediaItems | typeof collectionBooks | typeof series

// Legacy's `Book` and `Podcast` `afterDestroy` hooks clear the `libraryItemsBookFilters` / `libraryItemsPodcastFilters` count
// caches (`models/Book.js:198-199`, `models/Podcast.js:165-166`); nothing ports them yet. Whoever ports the cache must clear it here.
// Legacy `findAll` then `instance.destroy()` per row with a warn line before each; child rows go by the schema's
// `ON DELETE CASCADE` (foreign keys are on, as Sequelize sets them).
async function removeEach<R extends { id: string }>(db: Db, table: OrphanTable, find: (tx: Tx) => R[], message: (row: R) => string): Promise<number> {
  return db.transaction(
    (tx) => {
      const rows = find(tx)
      for (const row of rows) {
        logger.warn(message(row))
        tx.delete(table).where(eq(table.id, row.id)).run()
      }
      return rows.length
    },
    { behavior: 'immediate' }
  )
}

/** `Database.js:681-692`: podcasts with no library item (`libraryItems.mediaId = podcasts.id AND mediaType = 'podcast'`); warn `Found podcast "<title>" with no libraryItem - removing it`. */
export function removePodcastsWithNoLibraryItem(db: Db): Promise<number> {
  return removeEach(
    db,
    podcasts,
    (tx) =>
      tx
        .select({ id: podcasts.id, title: podcasts.title })
        .from(podcasts)
        .leftJoin(libraryItems, and(eq(libraryItems.mediaId, podcasts.id), eq(libraryItems.mediaType, 'podcast')))
        .where(isNull(libraryItems.id))
        .all(),
    (podcast) => `Found podcast "${podcast.title}" with no libraryItem - removing it`
  )
}

/** `:694-705`: the same for books (`mediaType = 'book'`); warn `Found book "<title>" with no libraryItem - removing it`. */
export function removeBooksWithNoLibraryItem(db: Db): Promise<number> {
  return removeEach(
    db,
    books,
    (tx) =>
      tx
        .select({ id: books.id, title: books.title })
        .from(books)
        .leftJoin(libraryItems, and(eq(libraryItems.mediaId, books.id), eq(libraryItems.mediaType, 'book')))
        .where(isNull(libraryItems.id))
        .all(),
    (book) => `Found book "${book.title}" with no libraryItem - removing it`
  )
}

/** `:707-727`: library items whose `mediaId` matches neither a book nor a podcast; warn `Found libraryItem "<id>" with no media - removing it`. */
export function removeLibraryItemsWithNoMedia(db: Db): Promise<number> {
  // The item → media side of legacy's association carries no `mediaType` scope.
  return removeEach(
    db,
    libraryItems,
    (tx) =>
      tx
        .select({ id: libraryItems.id })
        .from(libraryItems)
        .leftJoin(books, eq(books.id, libraryItems.mediaId))
        .leftJoin(podcasts, eq(podcasts.id, libraryItems.mediaId))
        .where(and(isNull(books.id), isNull(podcasts.id)))
        .all(),
    (libraryItem) => `Found libraryItem "${libraryItem.id}" with no media - removing it`
  )
}

/** `:729-748`: playlist items whose `mediaItemId` matches neither a book nor a podcast episode; warn `Found playlistMediaItem with no book or podcastEpisode - removing it`. */
export function removePlaylistMediaItemsWithNoMediaItem(db: Db): Promise<number> {
  // No `mediaItemType` scope on the playlist item → media side either (`models/PlaylistMediaItem.js:58-74`).
  return removeEach(
    db,
    playlistMediaItems,
    (tx) =>
      tx
        .select({ id: playlistMediaItems.id })
        .from(playlistMediaItems)
        .leftJoin(books, eq(books.id, playlistMediaItems.mediaItemId))
        .leftJoin(podcastEpisodes, eq(podcastEpisodes.id, playlistMediaItems.mediaItemId))
        .where(and(isNull(books.id), isNull(podcastEpisodes.id)))
        .all(),
    () => `Found playlistMediaItem with no book or podcastEpisode - removing it`
  )
}

/** `:750-761`: collection books with no book; warn `Found collectionBook with no book - removing it`. */
export function removeCollectionBooksWithNoBook(db: Db): Promise<number> {
  return removeEach(
    db,
    collectionBooks,
    (tx) => tx.select({ id: collectionBooks.id }).from(collectionBooks).leftJoin(books, eq(books.id, collectionBooks.bookId)).where(isNull(books.id)).all(),
    () => `Found collectionBook with no book - removing it`
  )
}

/** `:763-775`: series with no `bookSeries` row; warn `Found series "<name>" with no books - removing it`. */
export function removeEmptySeries(db: Db): Promise<number> {
  return removeEach(
    db,
    series,
    (tx) => tx.select({ id: series.id, name: series.name }).from(series).leftJoin(bookSeries, eq(bookSeries.seriesId, series.id)).where(isNull(bookSeries.id)).all(),
    (s) => `Found series "${s.name}" with no books - removing it`
  )
}

/** `Database.js:789-810`: the duplicate query verbatim (same user and media item; keep the newest `updatedAt`, ties keep the lowest id); per row warn `Found duplicate mediaProgress for mediaItem "<mediaItemId>" - removing it`, then delete that id. Answers the count. */
export async function removeDuplicateMediaProgress(db: Db): Promise<number> {
  return db.transaction(
    (tx) => {
      const duplicates = tx.all<{ id: string; mediaItemId: string }>(sql`SELECT mp1.id, mp1.mediaItemId
FROM mediaProgresses mp1
WHERE EXISTS (
    SELECT 1
    FROM mediaProgresses mp2
    WHERE mp2.mediaItemId = mp1.mediaItemId
    AND mp2.userId = mp1.userId
    AND (
        mp2.updatedAt > mp1.updatedAt
        OR (mp2.updatedAt = mp1.updatedAt AND mp2.id < mp1.id)
    )
)`)
      for (const duplicate of duplicates) {
        logger.warn(`Found duplicate mediaProgress for mediaItem "${duplicate.mediaItemId}" - removing it`)
        tx.delete(mediaProgresses).where(eq(mediaProgresses.id, duplicate.id)).run()
      }
      return duplicates.length
    },
    { behavior: 'immediate' }
  )
}

/** `DELETE FROM sessions WHERE expiresAt < now`; logs info `[Database] Cleaned up <n> expired sessions` when n > 0; on error logs `[Database] Error cleaning up expired sessions: <message>` and resolves 0. */
export async function cleanupExpiredSessions(db: Db, now: Date = new Date()): Promise<number> {
  try {
    const deletedCount = db.transaction((tx) => tx.delete(sessions).where(lt(sessions.expiresAt, now)).returning({ id: sessions.id }).all().length, { behavior: 'immediate' })
    if (deletedCount > 0) logger.info(`[Database] Cleaned up ${deletedCount} expired sessions`)
    return deletedCount
  } catch (error) {
    logger.error(`[Database] Error cleaning up expired sessions: ${(error as Error).message}`)
    return 0
  }
}

/** `UPDATE apiKeys SET isActive = 0, updatedAt = now WHERE isActive = 1 AND expiresAt < now` (Sequelize bulk update bumps `updatedAt`); logs `[Database] Deactivated <n> expired api keys` when n > 0, errors as `[Database] Error deactivating expired api keys: <message>` and resolves 0. */
export async function deactivateExpiredApiKeys(db: Db, now: Date = new Date()): Promise<number> {
  try {
    const affectedCount = db.transaction(
      (tx) =>
        tx
          .update(apiKeys)
          .set({ isActive: false, updatedAt: now })
          .where(and(eq(apiKeys.isActive, true), lt(apiKeys.expiresAt, now)))
          .returning({ id: apiKeys.id })
          .all().length,
      { behavior: 'immediate' }
    )
    if (affectedCount > 0) logger.info(`[Database] Deactivated ${affectedCount} expired api keys`)
    return affectedCount
  } catch (error) {
    logger.error(`[Database] Error deactivating expired api keys: ${(error as Error).message}`)
    return 0
  }
}

/** Every step above in legacy's order: the six orphan steps, then duplicates, sessions, API keys. Run by `CronService.start()` (WC4) and after a backup restore (BN5, which also calls `removeShortSessions`). Legacy runs the short-session step between the orphan steps and the duplicates; here it runs earlier (at `buildDeps`) and touches only `playbackSessions`, which no other step reads, so the result is the same. */
export async function runStartupCleanup(db: Db, now: Date = new Date()): Promise<void> {
  await removePodcastsWithNoLibraryItem(db)
  await removeBooksWithNoLibraryItem(db)
  await removeLibraryItemsWithNoMedia(db)
  await removePlaylistMediaItemsWithNoMediaItem(db)
  await removeCollectionBooksWithNoBook(db)
  await removeEmptySeries(db)
  await removeDuplicateMediaProgress(db)
  await cleanupExpiredSessions(db, now)
  await deactivateExpiredApiKeys(db, now)
}
