import { existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import { canDelete, checkCanAccessLibraryItem } from '../../auth/item-access'
import { usersOfLibrary } from '../../auth/library-access'
import type { AppConfig } from '../../config'
import type { Db } from '../../db'
import type { LibraryFileObject } from '../../db/json-types'
import { authors, books, libraryItems, mediaProgresses, podcastEpisodes, podcasts, series, type UserRow } from '../../db/schema'
import { logger } from '../../lib/logger'
import type { Plan3Ports } from '../../ports'
import { bookHasMediaFiles, bookIncludedDuration } from '../../serializers/book'
import type { CacheManager } from '../cache-manager'
import type { FeedCore } from '../feed-core'
import type { FilterDataCache } from '../filter-data-cache'
import { isPodcastMedia, type LibraryItemExpanded, type LibraryItemService } from '../library-items'
import { removeMediaItemsFromPlaylists } from '../playlist-core'

export interface ItemDeleteDeps {
  db: Db
  config: AppConfig
  libraryItems: LibraryItemService
  feeds: FeedCore
  filterData: FilterDataCache
  cache: CacheManager
  ports: Pick<Plan3Ports, 'realtime'>
}

/** `batchDelete`'s answer: `sendStatus(status)`, or `message` as `text/html`. `crash`: legacy's query throws and the process exits (porting/items.md). */
export type DeleteResult = { status: number; message?: string } | { crash: true }

/** `fs.remove` (fs-extra): recursive, and no error when the path is gone. */
const removePath = (path: string) => rm(path, { recursive: true, force: true })

/** The media ids, authors and series legacy collects before deleting an item (`LibraryItemController.js:118-131`, `:588-600`). */
function deletionIds(item: LibraryItemExpanded) {
  if (isPodcastMedia(item.media)) return { mediaItemIds: item.media.podcastEpisodes.map((ep) => ep.id), authorIds: [], seriesIds: [] }
  return { mediaItemIds: [item.media.id], authorIds: item.media.authors.map((au) => au.id), seriesIds: item.media.series.map((se) => se.id) }
}

/** Legacy `ApiRouter` deletion helpers (`:371-527`) and `LibraryItemController.delete` / `batchDelete` / `deleteLibraryFile`. */
export class ItemDeleteService {
  constructor(private readonly deps: ItemDeleteDeps) {}

  /** `ApiRouter.handleDeleteLibraryItem` (`:378`): progress, playlists, feed, cover cache, metadata folder, the rows, then `item_removed`. */
  async handleDeleteLibraryItem(libraryItemId: string, mediaItemIds: string[], libraryId: string): Promise<void> {
    const { db, config, feeds, cache, ports } = this.deps
    const numProgressRemoved = mediaItemIds.length ? (await db.delete(mediaProgresses).where(inArray(mediaProgresses.mediaItemId, mediaItemIds)).returning({ id: mediaProgresses.id })).length : 0
    if (numProgressRemoved > 0) logger.info(`[ApiRouter] Removed ${numProgressRemoved} media progress entries for library item "${libraryItemId}"`)

    await removeMediaItemsFromPlaylists({ db, ports }, mediaItemIds)
    await feeds.closeFeedForEntityId(libraryItemId)
    await cache.purgeCoverCache(libraryItemId)

    const itemMetadataPath = join(config.metadataPath, 'items', libraryItemId)
    if (existsSync(itemMetadataPath)) {
      logger.info(`[ApiRouter] Removing item metadata at "${itemMetadataPath}"`)
      await removePath(itemMetadataPath)
    }

    // `LibraryItem.removeById` and its afterDestroy hook, which destroys the book or podcast (episodes, book authors and series cascade)
    db.transaction(
      (tx) => {
        const row = tx.select({ mediaId: libraryItems.mediaId, mediaType: libraryItems.mediaType }).from(libraryItems).where(eq(libraryItems.id, libraryItemId)).get()
        tx.delete(libraryItems).where(eq(libraryItems.id, libraryItemId)).run()
        if (row?.mediaId && row.mediaType === 'book') tx.delete(books).where(eq(books.id, row.mediaId)).run()
        else if (row?.mediaId && row.mediaType === 'podcast') tx.delete(podcasts).where(eq(podcasts.id, row.mediaId)).run()
      },
      { behavior: 'immediate' }
    )

    ports.realtime.emitter('item_removed', { id: libraryItemId, libraryId }, usersOfLibrary(libraryId))
  }

  /** `ApiRouter.checkRemoveEmptySeries` (`:419`): series left with no book are deleted, then `series_removed` and their feeds closed. */
  async checkRemoveEmptySeries(seriesIds: string[]): Promise<void> {
    if (!seriesIds?.length) return
    const { db, filterData, feeds, ports } = this.deps
    try {
      const seriesToRemove = db.transaction(
        (tx) => {
          const rows = tx
            .select({ id: series.id, name: series.name, libraryId: series.libraryId })
            .from(series)
            .where(and(inArray(series.id, seriesIds), sql`(SELECT count(*) FROM bookSeries bs WHERE bs.seriesId = ${series.id}) = 0`))
            .all()
          if (rows.length)
            tx.delete(series)
              .where(
                inArray(
                  series.id,
                  rows.map((s) => s.id)
                )
              )
              .run()
          return rows
        },
        { behavior: 'immediate' }
      )
      for (const { id, name, libraryId } of seriesToRemove) {
        logger.info(`[ApiRouter] Series "${name}" is now empty. Removing series`)
        filterData.removeSeriesFromFilterData(libraryId!, id)
        ports.realtime.emitter('series_removed', { id, libraryId }, usersOfLibrary(libraryId))
      }
      if (seriesToRemove.length) await feeds.closeFeedsForEntityIds(seriesToRemove.map((s) => s.id))
    } catch (error) {
      logger.error(`[ApiRouter] Error removing empty series: ${(error as Error).message}`)
    }
  }

  /** `ApiRouter.checkRemoveAuthorsWithNoBooks` (`:477`): authors with no book and no asin, description or image are deleted, then `author_removed`. */
  async checkRemoveAuthorsWithNoBooks(authorIds: string[]): Promise<void> {
    if (!authorIds?.length) return
    const { db, filterData, ports } = this.deps
    const blank = (col: typeof authors.asin | typeof authors.description | typeof authors.imagePath) => or(isNull(col), eq(col, ''))
    try {
      const authorsToRemove = db.transaction(
        (tx) => {
          const rows = tx
            .select({ id: authors.id, name: authors.name, libraryId: authors.libraryId })
            .from(authors)
            .where(and(inArray(authors.id, authorIds), blank(authors.asin), blank(authors.description), blank(authors.imagePath), sql`(SELECT count(*) FROM bookAuthors ba WHERE ba.authorId = ${authors.id}) = 0`))
            .all()
          if (rows.length)
            tx.delete(authors)
              .where(
                inArray(
                  authors.id,
                  rows.map((au) => au.id)
                )
              )
              .run()
          return rows
        },
        { behavior: 'immediate' }
      )
      for (const { id, name, libraryId } of authorsToRemove) {
        filterData.removeAuthorFromFilterData(libraryId!, id)
        ports.realtime.emitter('author_removed', { id, libraryId }, usersOfLibrary(libraryId))
        logger.info(`[ApiRouter] Removed author "${name}" with no books`)
      }
    } catch (error) {
      logger.error(`[ApiRouter] Error removing authors: ${(error as Error).message}`)
    }
  }

  /** `LibraryItemController.delete` (`:114`); `hard` is `req.query.hard == 1`. */
  async deleteItem(item: LibraryItemExpanded, hard: boolean): Promise<void> {
    const { mediaItemIds, authorIds, seriesIds } = deletionIds(item)
    await this.handleDeleteLibraryItem(item.id, mediaItemIds, item.libraryId!)
    if (hard) await this.removeItemFolder(item.path!)
    if (authorIds.length) await this.checkRemoveAuthorsWithNoBooks(authorIds)
    if (seriesIds.length) await this.checkRemoveEmptySeries(seriesIds)
    await this.deps.filterData.resetLibraryIssuesFilterData(item.libraryId!)
  }

  /** `LibraryItemController.batchDelete` (`:558`). Series are checked before authors here, the other way round from `delete`. */
  async batchDelete(user: UserRow, libraryItemIds: unknown, hard: boolean): Promise<DeleteResult> {
    if (!canDelete(user)) {
      logger.warn(`[LibraryItemController] User "${user.username}" attempted to delete without permission`)
      return { status: 403 }
    }
    if (!(libraryItemIds as unknown[] | undefined)?.length || !Array.isArray(libraryItemIds)) return { status: 400, message: 'Invalid request body' }
    // Sequelize cannot build `id IN (...)` with an object or array entry and the rejection exits the process; other non-strings match nothing.
    if (libraryItemIds.some((id) => id !== null && typeof id === 'object')) return { crash: true }
    const ids = libraryItemIds.filter((id): id is string => typeof id === 'string')
    const itemsToDelete = ids.length ? await this.deps.libraryItems.findAllExpandedWhere({ ids }) : []
    if (!itemsToDelete.length) return { status: 404 }
    if (itemsToDelete.some((item) => !checkCanAccessLibraryItem(user, item))) return { status: 403 }

    const libraryId = itemsToDelete[0]!.libraryId!
    for (const item of itemsToDelete) {
      logger.info(`[LibraryItemController] (${hard ? 'Hard' : 'Soft'}) deleting Library Item "${item.media.title}" with id "${item.id}"`)
      const { mediaItemIds, authorIds, seriesIds } = deletionIds(item)
      await this.handleDeleteLibraryItem(item.id, mediaItemIds, item.libraryId!)
      if (hard) await this.removeItemFolder(item.path!)
      if (seriesIds.length) await this.checkRemoveEmptySeries(seriesIds)
      if (authorIds.length) await this.checkRemoveAuthorsWithNoBooks(authorIds)
    }
    await this.deps.filterData.resetLibraryIssuesFilterData(libraryId)
    return { status: 200 }
  }

  /** `LibraryItemController.deleteLibraryFile` (`:1012`): the file, its entries on the item and media (an episode row for a podcast), then `item_updated`. */
  async deleteLibraryFile(user: UserRow, item: LibraryItemExpanded, libraryFile: LibraryFileObject): Promise<void> {
    const { db, ports } = this.deps
    const fileId = libraryFile.ino
    const path = libraryFile.metadata.path
    logger.info(`[LibraryItemController] User "${user.username}" requested file delete at "${path}"`)
    await removePath(path).catch((error) => logger.error(`[LibraryItemController] Failed to delete library file at "${path}"`, error))

    const now = new Date()
    item.libraryFiles = (item.libraryFiles ?? []).filter((lf) => lf.ino !== fileId)
    const itemChanges: Partial<typeof libraryItems.$inferInsert> = { libraryFiles: item.libraryFiles }
    const media = item.media
    if (!isPodcastMedia(media)) {
      let mediaChanges: Partial<typeof books.$inferInsert> | null = null
      if ((media.audioFiles ?? []).some((af) => af.ino === fileId)) {
        media.audioFiles = media.audioFiles!.filter((af) => af.ino !== fileId)
        media.duration = bookIncludedDuration(media)
        mediaChanges = { audioFiles: media.audioFiles, duration: media.duration }
      } else if (media.ebookFile?.ino === fileId) {
        media.ebookFile = null
        mediaChanges = { ebookFile: null }
      }
      if (mediaChanges) {
        media.updatedAt = now
        await db
          .update(books)
          .set({ ...mediaChanges, updatedAt: now })
          .where(eq(books.id, media.id))
      }
      if (!bookHasMediaFiles(media) && !item.isMissing) {
        item.isMissing = true
        itemChanges.isMissing = true
      }
    } else {
      const episodeToRemove = media.podcastEpisodes.find((ep) => ep.audioFile?.ino === fileId)
      if (episodeToRemove) {
        await removeMediaItemsFromPlaylists({ db, ports }, [episodeToRemove.id])
        const numProgressRemoved = (await db.delete(mediaProgresses).where(eq(mediaProgresses.mediaItemId, episodeToRemove.id)).returning({ id: mediaProgresses.id })).length
        if (numProgressRemoved > 0) logger.info(`[LibraryItemController] Removed media progress for episode ${episodeToRemove.id}`)
        await db.delete(podcastEpisodes).where(eq(podcastEpisodes.id, episodeToRemove.id))
        media.podcastEpisodes = media.podcastEpisodes.filter((ep) => ep.audioFile?.ino !== fileId)
      }
    }

    item.updatedAt = now
    await db
      .update(libraryItems)
      .set({ ...itemChanges, updatedAt: now })
      .where(eq(libraryItems.id, item.id))
    ports.realtime.libraryItemEmitter('item_updated', item)
  }

  private async removeItemFolder(libraryItemPath: string): Promise<void> {
    logger.info(`[LibraryItemController] Deleting library item from file system at "${libraryItemPath}"`)
    await removePath(libraryItemPath).catch((error) => logger.error(`[LibraryItemController] Failed to delete library item from file system at "${libraryItemPath}"`, error))
  }
}
