import { existsSync } from 'node:fs'
import { mkdir, unlink } from 'node:fs/promises'
import { posix } from 'node:path'
import { and, count, eq, isNull, ne } from 'drizzle-orm'
import { canUpload } from '../../auth/item-access'
import { usersOfLibrary } from '../../auth/library-access'
import type { Db } from '../../db'
import { authors, bookAuthors, libraryItems, type AuthorRow, type UserRow } from '../../db/schema'
import type { AppConfig } from '../../config'
import { logger } from '../../lib/logger'
import { nameToLastFirst } from '../../lib/parse-full-name'
import { sanitize } from '../../lib/sanitize'
import { sequenceOrNull } from '../../lib/sorting'
import type { Plan3Ports } from '../../ports'
import { authorToOldJSON, authorToOldJSONExpanded } from '../../serializers/author'
import { libraryItemToOldJSONMinified } from '../../serializers/library-item'
import type { CacheManager } from '../cache-manager'
import type { FilterDataCache } from '../filter-data-cache'
import type { BookExpanded, LibraryItemExpanded, LibraryItemService } from '../library-items'
import { getForAuthor } from '../queries/library-items-book-filters'
import type { CoverService } from './covers'

export interface AuthorDeps {
  db: Db
  config: Pick<AppConfig, 'metadataPath'>
  libraryItems: Pick<LibraryItemService, 'findAllExpandedWhere' | 'saveMetadataFile'>
  filterData: Pick<FilterDataCache, 'removeAuthorFromFilterData'>
  cache: Pick<CacheManager, 'purgeImageCache'>
  covers: Pick<CoverService, 'downloadImageFile'>
  ports: Pick<Plan3Ports, 'realtime'>
}

/** How an author route answers: JSON, `sendStatus`, or `res.status(n).send(text)` (text/html). */
export type AuthorResult = { kind: 'json'; body: unknown } | { kind: 'status'; status: 200 | 403 } | { kind: 'html'; status: 400 | 500; message: string }

const UPDATE_KEYS = ['name', 'description', 'asin'] as const
type AuthorPayload = Partial<Pick<AuthorRow, 'name' | 'description' | 'asin' | 'lastFirst'>>

/** `Author.getLastFirst`. */
const getLastFirst = (name: string | null | undefined) => (name ? nameToLastFirst(name) : null)

/** `AuthorController`'s `sanitizeAuthorDescription`: `htmlSanitizer.sanitize`, empty becomes null. */
function sanitizeAuthorDescription(description: string): string | null {
  const sanitizedDescription = sanitize(description)
  if (sanitizedDescription !== description) logger.debug(`[AuthorController] Sanitized description from "${description}" to "${sanitizedDescription}"`)
  return sanitizedDescription || null
}

// `naturalSort` (fast-sort with this comparer): `Intl.Collator.compare` turns null and undefined into their strings, as legacy's does.
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

/** Legacy `AuthorController` (`controllers/AuthorController.js`), `AuthorFinder.saveAuthorImage` and the author model helpers it uses. */
export class AuthorService {
  constructor(private readonly deps: AuthorDeps) {}

  /** `Author.findByPk`. */
  async getById(authorId: string): Promise<AuthorRow | undefined> {
    return (await this.deps.db.select().from(authors).where(eq(authors.id, authorId)).limit(1))[0]
  }

  /** `BookAuthor.getCountForAuthor`. */
  private async countBooks(authorId: string): Promise<number> {
    return (await this.deps.db.select({ n: count() }).from(bookAuthors).where(eq(bookAuthors.authorId, authorId)))[0]!.n
  }

  /** `Author.getAllLibraryItemsForAuthor`: every item with a book of the author, no access filter, each book with all its authors. */
  private async getAllLibraryItemsForAuthor(authorId: string): Promise<LibraryItemExpanded[]> {
    const ids = (await this.deps.db.select({ id: libraryItems.id }).from(libraryItems).innerJoin(bookAuthors, eq(bookAuthors.bookId, libraryItems.mediaId)).where(eq(bookAuthors.authorId, authorId))).map((r) => r.id)
    return ids.length ? this.deps.libraryItems.findAllExpandedWhere({ ids }) : []
  }

  /** Sequelize `save()` of the changed columns: `updatedAt` moves with them. */
  private async save(author: AuthorRow, changes: Partial<AuthorRow>): Promise<void> {
    Object.assign(author, changes, { updatedAt: new Date() })
    await this.deps.db
      .update(authors)
      .set({ ...changes, updatedAt: author.updatedAt })
      .where(eq(authors.id, author.id))
  }

  /** `GET /authors/:id` (`findOne`): `include` is the raw comma list (no trim), `items` and `series` act. */
  async findOne(user: UserRow, author: AuthorRow, include: string[]): Promise<unknown> {
    const authorJson: Record<string, unknown> = authorToOldJSON(author)
    if (include.includes('items')) {
      const items = await getForAuthor(this.deps.db, author, user)
      if (include.includes('series')) {
        const seriesMap = new Map<string, { id: string; name: string | null; items: Array<ReturnType<typeof libraryItemToOldJSONMinified>> }>()
        for (const li of items) {
          for (const series of (li.media as BookExpanded).series ?? []) {
            const itemWithSeries = libraryItemToOldJSONMinified(li)
            ;(itemWithSeries.media.metadata as Record<string, unknown>).series = { id: series.id, name: series.name, nameIgnorePrefix: series.nameIgnorePrefix, sequence: series.bookSeries.sequence }
            const entry = seriesMap.get(series.id)
            if (entry) entry.items.push(itemWithSeries)
            else seriesMap.set(series.id, { id: series.id, name: series.name, items: [itemWithSeries] })
          }
        }
        const sequence = (li: ReturnType<typeof libraryItemToOldJSONMinified>) => sequenceOrNull(((li.media.metadata as Record<string, any>).series as { sequence: string | null }).sequence)
        for (const entry of seriesMap.values()) entry.items = entry.items.slice().sort((a, b) => collator.compare(sequence(a) as string, sequence(b) as string))
        authorJson.series = [...seriesMap.values()]
      }
      authorJson.libraryItems = items.map(libraryItemToOldJSONMinified)
    }
    return authorJson
  }

  /** `PATCH /authors/:id` (`update`): a rename onto another author of the library merges into that author. */
  async update(author: AuthorRow, body: Record<string, unknown>): Promise<AuthorResult> {
    const { db, ports } = this.deps
    const payload: AuthorPayload = {}
    for (const key in body) {
      const value = body[key]
      if ((UPDATE_KEYS as readonly string[]).includes(key) && (typeof value === 'string' || value === null)) payload[key as (typeof UPDATE_KEYS)[number]] = value as string | null
    }
    if (payload.description) payload.description = sanitizeAuthorDescription(payload.description)
    if (!Object.keys(payload).length) {
      logger.error(`[AuthorController] Invalid request payload. No valid keys found`, body)
      return { kind: 'html', status: 400, message: 'Invalid request payload. No valid keys found' }
    }

    const authorNameUpdate = payload.name !== undefined && payload.name !== author.name
    if (authorNameUpdate) payload.lastFirst = getLastFirst(payload.name)

    // Sequelize `where: { name, libraryId }` with a null value is `IS NULL`
    const existingAuthor = authorNameUpdate
      ? (await db
          .select()
          .from(authors)
          .where(and(ne(authors.id, author.id), payload.name === null ? isNull(authors.name) : eq(authors.name, payload.name!), author.libraryId === null ? isNull(authors.libraryId) : eq(authors.libraryId, author.libraryId)))
          .limit(1))[0]
      : undefined
    if (existingAuthor) return this.merge(author, existingAuthor)

    if (!authorNameUpdate && !author.lastFirst) payload.lastFirst = getLastFirst(author.name)

    // Sequelize `set` + `changed()`: only values that differ are written
    const changes: AuthorPayload = {}
    for (const [key, value] of Object.entries(payload) as Array<[keyof AuthorPayload, string | null]>) if (author[key] !== value) changes[key] = value
    const hasUpdated = Object.keys(changes).length > 0
    if (hasUpdated) {
      await this.save(author, changes)
      let numBooksForAuthor = 0
      if (authorNameUpdate) {
        // Loaded after the save, so each book already carries the new name (legacy renames it in memory)
        const items = await this.getAllLibraryItemsForAuthor(author.id)
        numBooksForAuthor = items.length
        for (const item of items) await this.deps.libraryItems.saveMetadataFile(item)
        if (items.length) ports.realtime.libraryItemsEmitter('items_updated', items)
      } else {
        numBooksForAuthor = await this.countBooks(author.id)
      }
      ports.realtime.emitter('author_updated', authorToOldJSONExpanded(author, numBooksForAuthor), usersOfLibrary(author.libraryId))
    }
    return { kind: 'json', body: { author: authorToOldJSON(author), updated: hasUpdated } }
  }

  /** The merge branch of `update`: the old author's books move to `existingAuthor`, then the old author is destroyed. */
  private async merge(author: AuthorRow, existingAuthor: AuthorRow): Promise<AuthorResult> {
    const { db, ports } = this.deps
    logger.info(`[AuthorController] Merging author "${author.name}" with "${existingAuthor.name}"`)
    const items = await this.getAllLibraryItemsForAuthor(author.id)
    for (const item of items) {
      const book = item.media as BookExpanded
      book.authors = book.authors.filter((au) => au.id !== author.id)
      book.authors.push(existingAuthor)
    }
    if (items.length) {
      await db.delete(bookAuthors).where(eq(bookAuthors.authorId, author.id))
      // `bulkCreate(..., { ignoreDuplicates: true })`: one timestamp, a book already linked to the author is skipped
      const createdAt = new Date()
      await db
        .insert(bookAuthors)
        .values(items.map((item) => ({ id: crypto.randomUUID(), bookId: item.media.id, authorId: existingAuthor.id, createdAt })))
        .onConflictDoNothing()
      for (const item of items) await this.deps.libraryItems.saveMetadataFile(item)
      ports.realtime.libraryItemsEmitter('items_updated', items)
    }

    const oldAuthorJSON = authorToOldJSON(author)
    await db.delete(authors).where(eq(authors.id, author.id))
    ports.realtime.emitter('author_removed', oldAuthorJSON, usersOfLibrary(oldAuthorJSON.libraryId))
    this.deps.filterData.removeAuthorFromFilterData(oldAuthorJSON.libraryId!, oldAuthorJSON.id)

    const numBooks = await this.countBooks(existingAuthor.id)
    ports.realtime.emitter('author_updated', authorToOldJSONExpanded(existingAuthor, numBooks), usersOfLibrary(existingAuthor.libraryId))
    return { kind: 'json', body: { author: authorToOldJSON(existingAuthor), merged: true } }
  }

  /** `DELETE /authors/:id` (`delete`): the author leaves every book; the image file stays, only its cache goes. */
  async delete(author: AuthorRow): Promise<void> {
    logger.info(`[AuthorController] Removing author "${author.name}"`)
    if (author.imagePath) await this.deps.cache.purgeImageCache(author.id)
    const items = await this.getAllLibraryItemsForAuthor(author.id)
    for (const item of items) {
      const book = item.media as BookExpanded
      book.authors = book.authors.filter((au) => au.id !== author.id)
    }
    // bookAuthors rows go with the author (ON DELETE CASCADE)
    await this.deps.db.delete(authors).where(eq(authors.id, author.id))
    for (const item of items) await this.deps.libraryItems.saveMetadataFile(item)
    this.deps.ports.realtime.emitter('author_removed', authorToOldJSON(author), usersOfLibrary(author.libraryId))
    this.deps.filterData.removeAuthorFromFilterData(author.libraryId!, author.id)
  }

  /**
   * `AuthorFinder.saveAuthorImage`: `<METADATA>/authors/<id>.png` when the url ends in `.png`, else `.jpg`, downloaded with the SSRF
   * guard; the bytes are checked only when the server sends no content type. Used by A7 (match).
   */
  async saveAuthorImage(author: Pick<AuthorRow, 'id'>, url: string): Promise<{ path: string } | { error: string }> {
    const authorDir = posix.join(this.deps.config.metadataPath, 'authors')
    await mkdir(authorDir, { recursive: true })
    const ext = url.toLowerCase().split('.').pop() === 'png' ? 'png' : 'jpg'
    const outputPath = posix.join(authorDir, `${author.id}.${ext}`)
    try {
      await this.deps.covers.downloadImageFile(url, outputPath)
      return { path: outputPath }
    } catch (error) {
      const errorMsg = (error as Error)?.message || 'Unknown error'
      logger.error(`[AuthorFinder] Download image file failed for "${url}"`, errorMsg)
      return { error: errorMsg }
    }
  }

  /** `POST /authors/:id/image` (`uploadImage`): from a web url only. */
  async uploadImage(user: UserRow, author: AuthorRow, body: Record<string, unknown>): Promise<AuthorResult> {
    if (!canUpload(user)) {
      logger.warn(`User "${user.username}" attempted to upload an image without permission`)
      return { kind: 'status', status: 403 }
    }
    const url = body.url
    if (!url) {
      logger.error(`[AuthorController] Invalid request payload. 'url' not in request body`)
      return { kind: 'html', status: 400, message: `Invalid request payload. 'url' not in request body` }
    }
    // `url.startsWith?.('http:')`: anything but a string has no `startsWith` and is refused
    if (typeof url !== 'string' || (!url.startsWith('http:') && !url.startsWith('https:'))) {
      logger.error(`[AuthorController] Invalid request payload. Invalid url "${url}"`)
      return { kind: 'html', status: 400, message: `Invalid request payload. Invalid url "${url}"` }
    }

    logger.debug(`[AuthorController] Requesting download author image from url "${url}"`)
    const result = await this.saveAuthorImage(author, url)
    if ('error' in result) return { kind: 'html', status: 400, message: result.error }

    if (author.imagePath) await this.deps.cache.purgeImageCache(author.id)
    // Saved even when the path is the same, so `updatedAt` busts the image cache
    await this.save(author, { imagePath: result.path })
    this.deps.ports.realtime.emitter('author_updated', authorToOldJSONExpanded(author, await this.countBooks(author.id)), usersOfLibrary(author.libraryId))
    return { kind: 'json', body: { author: authorToOldJSON(author) } }
  }

  /** `DELETE /authors/:id/image` (`deleteImage`): purges the cache and removes the file. */
  async deleteImage(author: AuthorRow): Promise<AuthorResult> {
    if (!author.imagePath) {
      logger.error(`[AuthorController] Author "${author.imagePath}" has no imagePath set`)
      return { kind: 'html', status: 400, message: 'Author has no image path set' }
    }
    logger.info(`[AuthorController] Removing image for author "${author.name}" at "${author.imagePath}"`)
    await this.deps.cache.purgeImageCache(author.id)
    // `CoverManager.removeFile`; an unlink failure (EACCES, a directory) throws: the 500 page, where legacy's process exits (porting/items.md)
    if (!existsSync(author.imagePath)) logger.warn(`[CoverManager] Attempting to remove file that does not exist ${author.imagePath}`)
    else await unlink(author.imagePath)
    await this.save(author, { imagePath: null })
    this.deps.ports.realtime.emitter('author_updated', authorToOldJSONExpanded(author, await this.countBooks(author.id)), usersOfLibrary(author.libraryId))
    return { kind: 'json', body: { author: authorToOldJSON(author) } }
  }
}
