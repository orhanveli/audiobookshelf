import { and, count, eq, sql } from 'drizzle-orm'
import { canUpdate, checkCanAccessLibraryItem } from '../../auth/item-access'
import type { Db } from '../../db'
import type { AudioFileObject, ChapterObject, EBookFileObject, LibraryFileObject } from '../../db/json-types'
import { authors, bookAuthors, books, bookSeries, libraryItems, podcasts, series, type AuthorRow, type UserRow } from '../../db/schema'
import { cronValidate } from '../../lib/cron-validate'
import { logger } from '../../lib/logger'
import { nameToLastFirst } from '../../lib/parse-full-name'
import { sanitize } from '../../lib/sanitize'
import { getTitleIgnorePrefix, sequenceOrNull, sortingPrefixes } from '../../lib/sorting'
import type { Plan3Ports } from '../../ports'
import { authorToOldJSON, authorToOldJSONExpanded } from '../../serializers/author'
import { bookHasAudioTracks, bookHasMediaFiles, bookIncludedDuration } from '../../serializers/book'
import { fileMetadataToJSON, getLibraryFileType } from '../../serializers/files'
import { libraryItemToOldJSON } from '../../serializers/library-item'
import type { FilterDataCache } from '../filter-data-cache'
import { isPodcastMedia, type BookExpanded, type LibraryItemExpanded, type LibraryItemService, type PodcastExpanded } from '../library-items'
import type { CoverService } from './covers'
import type { ItemDeleteService } from './delete'

export interface ItemUpdateDeps {
  db: Db
  libraryItems: LibraryItemService
  filterData: FilterDataCache
  deleter: ItemDeleteService
  covers: Pick<CoverService, 'uploadCoverRequest'>
  ports: Pick<Plan3Ports, 'realtime' | 'cron'>
}

/** How the route answers: JSON, `sendStatus`, `text/html`, or the 500 page (`crash`: legacy throws). */
export type UpdateResult = { kind: 'json'; body: unknown } | { kind: 'status'; status: number } | { kind: 'html'; status: 400 | 500; message: string } | { kind: 'crash' }

type Payload = Record<string, any>
type SeriesExpanded = BookExpanded['series'][number]

const BOOK_STRING_KEYS = ['title', 'subtitle', 'publishedYear', 'publishedDate', 'publisher', 'description', 'isbn', 'asin', 'language'] as const
// Legacy `Podcast.updateFromRequest` reads the old JSON names and writes the column names.
const PODCAST_STRING_KEYS = { title: 'title', author: 'author', releaseDate: 'releaseDate', feedUrl: 'feedURL', imageUrl: 'imageURL', description: 'description', itunesPageUrl: 'itunesPageURL', itunesId: 'itunesId', itunesArtistId: 'itunesArtistId', language: 'language', type: 'podcastType' } as const

const isStringArray = (value: unknown): value is string[] => Array.isArray(value) && !value.some((item) => typeof item !== 'string')
const isObject = (value: unknown): value is Payload => value !== null && typeof value === 'object'

/** Legacy `parseNameString.dedupeNames`: trimmed, non-empty, first spelling kept (exact match). */
function dedupeNames(names: unknown[]): string[] {
  const seen = new Set<string>()
  for (const name of names) if (typeof name === 'string' && name.trim()) seen.add(name.trim())
  return [...seen]
}

/**
 * Sets a column on the in-memory row and records it for the save only when the value really changes: Sequelize's `set` marks a
 * column changed only then, and `save()` writes nothing (no `updatedAt`) without a change.
 */
function assign<R extends object, K extends keyof R>(row: R, changes: Record<string, unknown>, key: K, value: R[K]): void {
  const old = row[key]
  const same = old instanceof Date && value instanceof Date ? old.valueOf() === value.valueOf() : typeof old === 'object' && old !== null ? JSON.stringify(old) === JSON.stringify(value) : old === value
  if (!same) changes[key as string] = value
  row[key] = value
}

/**
 * Legacy `LibraryItemController.updateMedia`, `batchUpdate`, `updateTracks`, `updateMediaChapters`, `updateEbookFileStatus` and the
 * `Book` / `Podcast` model writes they call. The item is the one `requireLibraryItem` loaded; it is changed in place, as legacy's
 * Sequelize instance is, and serialized from memory.
 */
export class ItemUpdateService {
  constructor(private readonly deps: ItemUpdateDeps) {}

  /** `updateMedia` (`LibraryItemController.js:208`). */
  async updateMedia(user: UserRow, item: LibraryItemExpanded, body: unknown): Promise<UpdateResult> {
    const payload: Payload = isObject(body) ? body : {}
    if (payload.url) {
      // `uploadCover(req, res, false)`: an answer ends the request, a success saves the cover and the update goes on
      const answer = await this.deps.covers.uploadCoverRequest(user, item, payload, undefined, false)
      if (answer) return answer
    }

    let isPodcastAutoDownloadUpdated = false
    if (isPodcastMedia(item.media)) {
      if (payload.autoDownloadEpisodes !== undefined && item.media.autoDownloadEpisodes !== payload.autoDownloadEpisodes) isPodcastAutoDownloadUpdated = true
      else if (payload.autoDownloadSchedule !== undefined && item.media.autoDownloadSchedule !== payload.autoDownloadSchedule) isPodcastAutoDownloadUpdated = true
      if (payload.autoDownloadSchedule && !cronValidate(payload.autoDownloadSchedule)) {
        logger.error(`[LibraryItemController] Invalid auto download schedule cron expression "${payload.autoDownloadSchedule}" for library item "${item.media.title}"`)
        return { kind: 'html', status: 400, message: 'Invalid auto download schedule cron expression' }
      }
    }

    // `(await media.updateFromRequest(payload)) || mediaPayload.url`: a falsy `url` is the value (`updated` is then dropped from the JSON when undefined)
    // the emptied series are checked inside, before the authors, as legacy does (`:233-245`)
    const relations = await this.applyMediaPayload(item, payload, payload.url, true)
    if (relations === 'crash') return { kind: 'crash' }
    const { hasUpdates, authorsRemoved } = relations
    if (authorsRemoved.length) {
      logger.debug(`[LibraryItemController] Authors were removed from book. Check if authors are now empty.`)
      await this.deps.deleter.checkRemoveAuthorsWithNoBooks(authorsRemoved)
    }

    if (hasUpdates) {
      await this.touchItem(item)
      await this.deps.libraryItems.saveMetadataFile(item)
      if (isPodcastAutoDownloadUpdated) this.deps.ports.cron.checkUpdatePodcastCron(item)
      logger.debug(`[LibraryItemController] Updated library item media ${item.media.title}`)
      this.deps.ports.realtime.libraryItemEmitter('item_updated', item)
    }
    return { kind: 'json', body: { updated: hasUpdates, libraryItem: libraryItemToOldJSON(item) } }
  }

  /** `batchUpdate` (`:630`). Unlike `updateMedia` it never calls `checkUpdatePodcastCron` (legacy). */
  async batchUpdate(user: UserRow, body: unknown): Promise<UpdateResult> {
    if (!canUpdate(user)) {
      logger.warn(`[LibraryItemController] User "${user.username}" attempted to batch update without permission`)
      return { kind: 'status', status: 403 }
    }
    if (!Array.isArray(body) || !body.length) {
      logger.error(`[LibraryItemController] Batch update failed. Invalid payload`)
      return { kind: 'status', status: 400 }
    }
    const libraryItemIds = [...new Set(body.map((up) => up?.id).filter((id) => id))]
    if (!libraryItemIds.length || libraryItemIds.length !== body.length) {
      logger.error(`[LibraryItemController] Batch update failed. Each update payload must have a unique library item id`)
      return { kind: 'status', status: 400 }
    }
    // Sequelize cannot build `id IN (...)` with an object id and the rejection exits the process; other non-strings match nothing.
    if (libraryItemIds.some((id) => typeof id === 'object')) return { kind: 'crash' }
    const ids = libraryItemIds.filter((id): id is string => typeof id === 'string')
    const items = ids.length ? await this.deps.libraryItems.findAllExpandedWhere({ ids }) : []
    if (body.length !== items.length) {
      logger.error(`[LibraryItemController] Batch update failed. Not all library items found`)
      return { kind: 'status', status: 404 }
    }
    if (items.some((item) => !checkCanAccessLibraryItem(user, item))) return { kind: 'status', status: 403 }

    let itemsUpdated = 0
    const seriesIdsRemoved: string[] = []
    const authorIdsRemoved: string[] = []
    for (const updatePayload of body) {
      const mediaPayload = updatePayload.mediaPayload
      const item = items.find((li) => li.id === updatePayload.id)!
      // Legacy reads `mediaPayload.autoDownloadSchedule` unguarded: a missing or null payload throws and the process exits (porting/items.md).
      // Any other primitive has none of the keys `updateFromRequest` reads, so it changes nothing, as `{}`.
      if (mediaPayload === null || mediaPayload === undefined) return { kind: 'crash' }
      if (isPodcastMedia(item.media) && mediaPayload.autoDownloadSchedule && !cronValidate(mediaPayload.autoDownloadSchedule)) {
        logger.warn(`[LibraryItemController] Invalid auto download schedule cron expression "${mediaPayload.autoDownloadSchedule}" for library item "${item.media.title}" - skipping update`)
        continue
      }
      const relations = await this.applyMediaPayload(item, isObject(mediaPayload) ? mediaPayload : {}, false, false)
      if (relations === 'crash') return { kind: 'crash' }
      seriesIdsRemoved.push(...relations.seriesRemoved)
      authorIdsRemoved.push(...relations.authorsRemoved)
      if (relations.hasUpdates) {
        await this.touchItem(item)
        await this.deps.libraryItems.saveMetadataFile(item)
        logger.debug(`[LibraryItemController] Updated library item media "${item.media.title}"`)
        this.deps.ports.realtime.libraryItemEmitter('item_updated', item)
        itemsUpdated++
      }
    }
    if (seriesIdsRemoved.length) await this.deps.deleter.checkRemoveEmptySeries(seriesIdsRemoved)
    if (authorIdsRemoved.length) await this.deps.deleter.checkRemoveAuthorsWithNoBooks(authorIdsRemoved)
    return { kind: 'json', body: { success: true, updates: itemsUpdated } }
  }

  /** `updateTracks` (`:481`). */
  async updateTracks(item: LibraryItemExpanded, body: unknown): Promise<UpdateResult> {
    const orderedFileData = isObject(body) ? body.orderedFileData : undefined
    const media = item.media
    if (isPodcastMedia(media)) {
      logger.error(`[LibraryItemController] updateTracks invalid media type ${item.id}`)
      return { kind: 'status', status: 400 }
    }
    const audioFiles = media.audioFiles ?? []
    if (!Array.isArray(orderedFileData) || !orderedFileData.length || orderedFileData.some((fileData) => !fileData?.ino || !audioFiles.some((af) => af.ino === fileData.ino))) {
      logger.error(`[LibraryItemController] updateTracks invalid orderedFileData ${item.id}`)
      return { kind: 'status', status: 400 }
    }
    let index = 1
    const updatedAudioFiles: AudioFileObject[] = orderedFileData.map((fileData) => {
      const audioFile = audioFiles.find((af) => af.ino === fileData.ino)!
      audioFile.manuallyVerified = true
      audioFile.exclude = !!fileData.exclude
      audioFile.index = audioFile.exclude ? -1 : index++
      return audioFile
    })
    updatedAudioFiles.sort((a, b) => a.index - b.index)
    media.audioFiles = updatedAudioFiles
    media.duration = bookIncludedDuration(media)
    await this.saveBook(media, { audioFiles: updatedAudioFiles, duration: media.duration })
    this.deps.ports.realtime.libraryItemEmitter('item_updated', item)
    return { kind: 'json', body: libraryItemToOldJSON(item) }
  }

  /** `updateMediaChapters` (`:904`); the route's middleware already refused a user without `update`. */
  async updateChapters(user: UserRow, item: LibraryItemExpanded, body: unknown): Promise<UpdateResult> {
    if (!canUpdate(user)) {
      logger.error(`[LibraryItemController] User "${user.username}" attempted to update chapters with invalid permissions`)
      return { kind: 'status', status: 403 }
    }
    const media = item.media
    if (item.isMissing || isPodcastMedia(media) || !bookHasAudioTracks(media)) {
      logger.error(`[LibraryItemController] Invalid library item`)
      return { kind: 'status', status: 500 }
    }
    const chapters = isObject(body) ? body.chapters : undefined
    const invalid = (c: Payload) => !c.title || typeof c.title !== 'string' || c.start === undefined || typeof c.start !== 'number' || c.end === undefined || typeof c.end !== 'number'
    // Legacy's `some` stops at the first invalid entry; reaching a null one first, `c.title` throws and the process exits (porting/items.md).
    const firstInvalid = Array.isArray(chapters) ? chapters.findIndex((c) => c === null || c === undefined || invalid(c)) : -1
    if (firstInvalid !== -1 && (chapters[firstInvalid] === null || chapters[firstInvalid] === undefined)) return { kind: 'crash' }
    if (!Array.isArray(chapters) || firstInvalid !== -1) {
      logger.error(`[LibraryItemController] Invalid payload`)
      return { kind: 'status', status: 400 }
    }

    const current: ChapterObject[] = media.chapters ?? []
    let hasUpdates = false
    if (chapters.length !== current.length) {
      media.chapters = chapters.map((c, index) => ({ id: index, title: c.title, start: c.start, end: c.end }) as ChapterObject)
      hasUpdates = true
    } else {
      for (const [index, chapter] of chapters.entries()) {
        const currentChapter = current[index]!
        if (currentChapter.title !== chapter.title || currentChapter.start !== chapter.start || currentChapter.end !== chapter.end) {
          currentChapter.title = chapter.title
          currentChapter.start = chapter.start
          currentChapter.end = chapter.end
          hasUpdates = true
        }
      }
    }
    if (hasUpdates) {
      await this.saveBook(media, { chapters: media.chapters })
      await this.deps.libraryItems.saveMetadataFile(item)
      this.deps.ports.realtime.libraryItemEmitter('item_updated', item)
    }
    return { kind: 'json', body: { success: true, updated: hasUpdates } }
  }

  /** `updateEbookFileStatus` (`:1165`): a supplementary ebook becomes the primary one, the primary one becomes supplementary. */
  async updateEbookFileStatus(item: LibraryItemExpanded, libraryFile: LibraryFileObject): Promise<UpdateResult> {
    const media = item.media
    if (isPodcastMedia(media)) {
      logger.error(`[LibraryItemController] Invalid media type for ebook file status update`)
      return { kind: 'status', status: 400 }
    }
    const isEBookFile = (lf: LibraryFileObject) => getLibraryFileType(lf.metadata?.ext) === 'ebook'
    if (!isEBookFile(libraryFile)) {
      logger.error(`[LibraryItemController] Invalid ebook file id "${libraryFile.ino}"`)
      return { kind: 'html', status: 400, message: 'Invalid ebook file id' }
    }
    const ebookLibraryFileInos = (item.libraryFiles ?? []).filter(isEBookFile).map((lf) => lf.ino)

    let primaryEbookFile: EBookFileObject | null = null
    if (libraryFile.isSupplementary) {
      logger.info(`[LibraryItemController] Updating ebook file "${libraryFile.metadata.filename}" to primary`)
      // `LibraryFile.toJSON()` without `isSupplementary` and `fileType`, plus `ebookFormat` (the format from the extension)
      primaryEbookFile = { ino: libraryFile.ino, metadata: fileMetadataToJSON(libraryFile.metadata), addedAt: libraryFile.addedAt, updatedAt: libraryFile.updatedAt, ebookFormat: libraryFile.metadata.ext ? libraryFile.metadata.ext.slice(1).toLowerCase() : '' }
    } else {
      logger.info(`[LibraryItemController] Updating ebook file "${libraryFile.metadata.filename}" to supplementary`)
    }
    media.ebookFile = primaryEbookFile
    await this.saveBook(media, { ebookFile: primaryEbookFile })

    for (const lf of item.libraryFiles ?? []) if (ebookLibraryFileInos.includes(lf.ino)) lf.isSupplementary = lf.ino !== primaryEbookFile?.ino
    item.isMissing = !bookHasMediaFiles(media)
    item.updatedAt = new Date()
    await this.deps.db.update(libraryItems).set({ libraryFiles: item.libraryFiles, isMissing: item.isMissing, updatedAt: item.updatedAt }).where(eq(libraryItems.id, item.id))
    this.deps.ports.realtime.libraryItemEmitter('item_updated', item)
    return { kind: 'status', status: 200 }
  }

  /**
   * `media.updateFromRequest`, then for a book `updateSeriesFromRequest` and `updateAuthorsFromRequest` with legacy's filter-data calls.
   * `checkSeriesNow`: `updateMedia` checks the emptied series right after the series update (before authors); `batchUpdate` collects them.
   */
  private async applyMediaPayload(item: LibraryItemExpanded, payload: Payload, orElse: unknown, checkSeriesNow: boolean): Promise<{ hasUpdates: unknown; seriesRemoved: string[]; authorsRemoved: string[] } | 'crash'> {
    const media = item.media
    const libraryId = item.libraryId!
    if (isPodcastMedia(media)) return { hasUpdates: (await this.updatePodcastFromRequest(media, payload)) || orElse, seriesRemoved: [], authorsRemoved: [] }

    let hasUpdates: unknown = (await this.updateBookFromRequest(media, payload)) || orElse
    const seriesRemoved: string[] = []
    const authorsRemoved: string[] = []
    const metadata = payload.metadata
    if (Array.isArray(metadata?.series)) {
      // Legacy's `some` stops at the first invalid entry (the update is then ignored); reaching a null one first, `se.name` throws and the process exits (porting/items.md).
      const series: unknown[] = metadata.series
      const firstInvalid = series.findIndex((se) => se === null || se === undefined || !(se as Payload).name || typeof (se as Payload).name !== 'string')
      if (firstInvalid !== -1 && (series[firstInvalid] === null || series[firstInvalid] === undefined)) return 'crash'
      const seriesUpdate = await this.updateSeriesFromRequest(media, metadata.series, libraryId)
      if (seriesUpdate) {
        const removedIds = seriesUpdate.seriesRemoved.map((se) => se.id)
        if (checkSeriesNow && removedIds.length) {
          logger.debug(`[LibraryItemController] Series were removed from book. Check if series are now empty.`)
          await this.deps.deleter.checkRemoveEmptySeries(removedIds)
        } else seriesRemoved.push(...removedIds)
        for (const se of seriesUpdate.seriesAdded) this.deps.filterData.addSeriesToFilterData(libraryId, se.name!, se.id)
        if (seriesUpdate.hasUpdates) hasUpdates = true
      }
    }
    if (Array.isArray(metadata?.authors)) {
      if (metadata.authors.some((au: unknown) => au === null || au === undefined)) return 'crash'
      const authorNames = metadata.authors.map((au: Payload) => (typeof au.name === 'string' ? au.name.trim() : null)).filter((au: string | null) => au)
      const authorUpdate = await this.updateAuthorsFromRequest(media, authorNames, libraryId)
      if (authorUpdate.authorsRemoved.length) {
        authorsRemoved.push(...authorUpdate.authorsRemoved.map((au) => au.id))
        hasUpdates = true
      }
      if (authorUpdate.authorsAdded.length) {
        for (const au of authorUpdate.authorsAdded) this.deps.filterData.addAuthorToFilterData(libraryId, au.name!, au.id)
        hasUpdates = true
      }
    }
    return { hasUpdates, seriesRemoved, authorsRemoved }
  }

  /** `Book.updateFromRequest` (`Book.js:370`). */
  private async updateBookFromRequest(book: BookExpanded, payload: Payload): Promise<boolean> {
    let hasUpdates = false
    const changes: Record<string, unknown> = {}
    const metadata = payload.metadata
    if (metadata) {
      for (const key of BOOK_STRING_KEYS) {
        let value = typeof metadata[key] === 'number' ? String(metadata[key]) : metadata[key]
        if ((typeof value === 'string' || value === null) && book[key] !== value) {
          if (key === 'description' && value) {
            const sanitized = sanitize(value)
            if (sanitized !== value) {
              logger.debug(`[Book] "${book.title}" Sanitized description from "${value}" to "${sanitized}"`)
              value = sanitized
            }
          }
          assign(book, changes, key, value || null)
          if (key === 'title') assign(book, changes, 'titleIgnorePrefix', getTitleIgnorePrefix(book.title, sortingPrefixes()))
          hasUpdates = true
        }
      }
      for (const key of ['explicit', 'abridged'] as const) {
        if (metadata[key] !== undefined && book[key] !== !!metadata[key]) {
          assign(book, changes, key, !!metadata[key])
          hasUpdates = true
        }
      }
      for (const key of ['narrators', 'genres'] as const) {
        if (isStringArray(metadata[key]) && JSON.stringify(book[key]) !== JSON.stringify(metadata[key])) {
          assign(book, changes, key, metadata[key])
          hasUpdates = true
        }
      }
    }
    if (isStringArray(payload.tags) && JSON.stringify(book.tags) !== JSON.stringify(payload.tags)) {
      assign(book, changes, 'tags', payload.tags)
      hasUpdates = true
    }
    if (hasUpdates) await this.saveBook(book, changes)
    return hasUpdates
  }

  /** `Podcast.updateFromRequest` (`Podcast.js:211`). */
  private async updatePodcastFromRequest(podcast: PodcastExpanded, payload: Payload): Promise<boolean> {
    let hasUpdates = false
    const changes: Record<string, unknown> = {}
    const metadata = payload.metadata
    if (metadata) {
      for (const [key, column] of Object.entries(PODCAST_STRING_KEYS)) {
        let value = typeof metadata[key] === 'number' ? String(metadata[key]) : metadata[key]
        if ((typeof value === 'string' || value === null) && value !== podcast[column]) {
          if (key === 'description' && value) {
            const sanitized = sanitize(value)
            if (sanitized !== value) {
              logger.debug(`[Podcast] "${podcast.title}" Sanitized description from "${value}" to "${sanitized}"`)
              value = sanitized
            }
          }
          assign(podcast, changes, column, value || null)
          if (key === 'title') assign(podcast, changes, 'titleIgnorePrefix', getTitleIgnorePrefix(podcast.title, sortingPrefixes()))
          hasUpdates = true
        }
      }
      if (metadata.explicit !== undefined && metadata.explicit !== podcast.explicit) {
        assign(podcast, changes, 'explicit', !!metadata.explicit)
        hasUpdates = true
      }
      if (isStringArray(metadata.genres) && JSON.stringify(podcast.genres) !== JSON.stringify(metadata.genres)) {
        assign(podcast, changes, 'genres', metadata.genres)
        hasUpdates = true
      }
    }
    if (isStringArray(payload.tags) && JSON.stringify(podcast.tags) !== JSON.stringify(payload.tags)) {
      assign(podcast, changes, 'tags', payload.tags)
      hasUpdates = true
    }
    if (payload.autoDownloadEpisodes !== undefined && payload.autoDownloadEpisodes !== podcast.autoDownloadEpisodes) {
      assign(podcast, changes, 'autoDownloadEpisodes', !!payload.autoDownloadEpisodes)
      hasUpdates = true
    }
    if (typeof payload.autoDownloadSchedule === 'string' && payload.autoDownloadSchedule !== podcast.autoDownloadSchedule) {
      assign(podcast, changes, 'autoDownloadSchedule', payload.autoDownloadSchedule)
      hasUpdates = true
    }
    if (typeof payload.lastEpisodeCheck === 'number' && payload.lastEpisodeCheck !== podcast.lastEpisodeCheck?.valueOf()) {
      assign(podcast, changes, 'lastEpisodeCheck', new Date(payload.lastEpisodeCheck))
      hasUpdates = true
    }
    for (const key of ['maxEpisodesToKeep', 'maxNewEpisodesToDownload'] as const) {
      if (typeof payload[key] === 'number' && payload[key] !== podcast[key]) {
        assign(podcast, changes, key, payload[key])
        hasUpdates = true
      }
    }
    if (hasUpdates) await this.saveRow(podcasts, podcast, changes)
    return hasUpdates
  }

  /** `Book.updateAuthorsFromRequest` (`Book.js:440`). */
  private async updateAuthorsFromRequest(book: BookExpanded, names: string[], libraryId: string): Promise<{ authorsRemoved: AuthorRow[]; authorsAdded: AuthorRow[] }> {
    const { db, ports } = this.deps
    names = dedupeNames(names)
    const cleaned = names.map((a) => a.toLowerCase()).filter((a) => a)
    const authorsRemoved = book.authors.filter((au) => !cleaned.includes(au.name!.toLowerCase()))
    const newAuthorNames = names.filter((a) => !book.authors.some((au) => au.name!.toLowerCase() === a.toLowerCase()))

    for (const author of authorsRemoved) {
      await db.delete(bookAuthors).where(and(eq(bookAuthors.authorId, author.id), eq(bookAuthors.bookId, book.id)))
      const numBooks = await this.countBooksForAuthor(author.id)
      if (numBooks > 0) ports.realtime.emitter('author_updated', authorToOldJSONExpanded(author, numBooks))
      logger.debug(`[Book] "${book.title}" Removed author "${author.name}"`)
      book.authors = book.authors.filter((au) => au.id !== author.id)
    }
    const authorsAdded: AuthorRow[] = []
    for (const authorName of newAuthorNames) {
      const { author, created } = await this.findOrCreateAuthor(authorName, libraryId)
      // findOrCreate matches case-insensitively, so a second spelling can resolve to an author just linked
      if (book.authors.some((au) => au.id === author.id)) continue
      const inserted = await db.insert(bookAuthors).values({ id: crypto.randomUUID(), bookId: book.id, authorId: author.id, createdAt: new Date() }).onConflictDoNothing().returning({ id: bookAuthors.id })
      if (!inserted.length) {
        book.authors.push(author)
        continue
      }
      if (created) ports.realtime.emitter('author_added', authorToOldJSON(author))
      else ports.realtime.emitter('author_updated', authorToOldJSONExpanded(author, await this.countBooksForAuthor(author.id)))
      logger.debug(`[Book] "${book.title}" Added author "${author.name}"`)
      book.authors.push(author)
      authorsAdded.push(author)
    }
    return { authorsRemoved, authorsAdded }
  }

  /** `Book.updateSeriesFromRequest` (`Book.js:504`); null when an entry has no string name. */
  private async updateSeriesFromRequest(book: BookExpanded, seriesObjects: Payload[], libraryId: string) {
    if (seriesObjects.some((se) => !se.name || typeof se.name !== 'string')) return null
    const { db } = this.deps
    const namesCleaned = seriesObjects.map((se) => se.name.toLowerCase())
    const seriesRemoved = book.series.filter((se) => !namesCleaned.includes(se.name!.toLowerCase()))
    const seriesAdded: SeriesExpanded[] = []
    let hasUpdates = false
    const setSequence = async (se: SeriesExpanded, sequence: string | null) => {
      se.bookSeries.sequence = sequence
      await db.update(bookSeries).set({ sequence }).where(eq(bookSeries.id, se.bookSeries.id))
      logger.debug(`[Book] "${book.title}" Updated series "${se.name}" sequence ${sequence}`)
    }
    for (const seriesObj of seriesObjects) {
      const sequence = typeof seriesObj.sequence === 'string' ? sequenceOrNull(seriesObj.sequence) : null
      const existing = book.series.find((se) => se.name!.toLowerCase() === seriesObj.name.toLowerCase())
      if (existing) {
        if (existing.bookSeries.sequence !== sequence) {
          await setSequence(existing, sequence)
          hasUpdates = true
        }
        continue
      }
      const row = await this.findOrCreateSeries(seriesObj.name, libraryId)
      const created = (await db.insert(bookSeries).values({ id: crypto.randomUUID(), bookId: book.id, seriesId: row.id, sequence, createdAt: new Date() }).onConflictDoNothing().returning())[0]
      let se: SeriesExpanded
      if (created) {
        se = { ...row, bookSeries: created }
        seriesAdded.push(se)
        hasUpdates = true
        logger.debug(`[Book] "${book.title}" Added series "${se.name}"`)
      } else {
        se = {
          ...row,
          bookSeries: (
            await db
              .select()
              .from(bookSeries)
              .where(and(eq(bookSeries.bookId, book.id), eq(bookSeries.seriesId, row.id)))
          )[0]!
        }
        if (se.bookSeries.sequence !== sequence) {
          await setSequence(se, sequence)
          hasUpdates = true
        }
      }
      book.series.push(se)
    }
    for (const se of seriesRemoved) {
      await db.delete(bookSeries).where(and(eq(bookSeries.seriesId, se.id), eq(bookSeries.bookId, book.id)))
      book.series = book.series.filter((s) => s.id !== se.id)
      logger.debug(`[Book] "${book.title}" Removed series ${se.id}`)
      hasUpdates = true
    }
    return { seriesRemoved, seriesAdded, hasUpdates }
  }

  /** `Author.findOrCreateByNameAndLibrary` (`Author.js:117`): matched with SQLite `lower(name)` against JavaScript's lower case, as legacy. */
  private async findOrCreateAuthor(name: string, libraryId: string): Promise<{ author: AuthorRow; created: boolean }> {
    const { db } = this.deps
    const found = (
      await db
        .select()
        .from(authors)
        .where(and(sql`lower(${authors.name}) = ${name.toLowerCase()}`, eq(authors.libraryId, libraryId)))
        .limit(1)
    )[0]
    if (found) return { author: found, created: false }
    const now = new Date()
    const author = (
      await db
        .insert(authors)
        .values({ id: crypto.randomUUID(), name, lastFirst: name ? nameToLastFirst(name) : null, libraryId, createdAt: now, updatedAt: now })
        .returning()
    )[0]!
    return { author, created: true }
  }

  /** `Series.findOrCreateByNameAndLibrary` (`Series.js:75`): the unique index is on the exact name, which `lower()` can miss. */
  private async findOrCreateSeries(name: string, libraryId: string) {
    const { db } = this.deps
    const found = (
      await db
        .select()
        .from(series)
        .where(and(sql`lower(${series.name}) = ${name.toLowerCase()}`, eq(series.libraryId, libraryId)))
        .limit(1)
    )[0]
    if (found) return found
    const now = new Date()
    const created = (
      await db
        .insert(series)
        .values({ id: crypto.randomUUID(), name, nameIgnorePrefix: getTitleIgnorePrefix(name, sortingPrefixes()), libraryId, createdAt: now, updatedAt: now })
        .onConflictDoNothing()
        .returning()
    )[0]
    return (
      created ??
      (
        await db
          .select()
          .from(series)
          .where(and(eq(series.name, name), eq(series.libraryId, libraryId)))
      )[0]!
    )
  }

  private async countBooksForAuthor(authorId: string): Promise<number> {
    return (await this.deps.db.select({ n: count() }).from(bookAuthors).where(eq(bookAuthors.authorId, authorId)))[0]!.n
  }

  /** `media.save()`: only when a value really changed, with `updatedAt` (Sequelize skips a save without changes). */
  private saveBook(book: BookExpanded, changes: Record<string, unknown>) {
    return this.saveRow(books, book, changes)
  }

  private async saveRow<T extends typeof books | typeof podcasts>(table: T, media: { id: string; updatedAt: Date }, changes: Record<string, unknown>) {
    if (!Object.keys(changes).length) return
    media.updatedAt = new Date()
    await this.deps.db
      .update(table)
      .set({ ...changes, updatedAt: media.updatedAt } as never)
      .where(eq(table.id, media.id))
  }

  /** `libraryItem.changed('updatedAt', true); await libraryItem.save()`. */
  private async touchItem(item: LibraryItemExpanded) {
    item.updatedAt = new Date()
    await this.deps.db.update(libraryItems).set({ updatedAt: item.updatedAt }).where(eq(libraryItems.id, item.id))
  }
}
