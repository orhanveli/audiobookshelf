import { Hono, type Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { AppEnv } from '../../app'
import { canDelete, canUpdate } from '../../auth/item-access'
import { canAccessLibrary } from '../../auth/library-access'
import type { AppDeps } from '../../deps'
import { json } from '../../http/json'
import { errorPage } from '../../http/not-found'
import { requireLibraryAccess } from '../../http/permissions'
import { qsQuery } from '../../http/query'
import { sendStatus } from '../../http/send-status'
import { logger } from '../../lib/logger'
import { stripAllTags } from '../../lib/sanitize'
import type { CollectionRow } from '../../services/collections-feeds/collections'

const text = (c: Context, body: string, status: ContentfulStatusCode) => c.body(body, status, { 'content-type': 'text/html; charset=utf-8' })

/** Where legacy throws inside the async handler: its `unhandledRejection` handler exits the process; here the request fails (porting/collections-feeds.md). */
const crash = (c: Context) => errorPage(c, 500, 'Internal Server Error')

/** Legacy `(req.query.include || '').split(',')`; null where legacy's `.split` throws (an array or object `include`). */
function includeOf(c: Context): string[] | null {
  const raw = qsQuery(c).include
  if (!raw) return ['']
  return typeof raw === 'string' ? raw.split(',') : null
}

const paging = (raw: unknown): number => (raw === undefined ? 0 : !isNaN(raw as number) ? Number(raw) : 0)

/** Legacy `(req.body.books || []).filter((b) => !!b && typeof b == 'string')`; null where `.filter` throws (a truthy non-array). */
function bookIdsOf(body: Record<string, unknown>): string[] | null {
  const books = body.books || []
  return Array.isArray(books) ? books.filter((b): b is string => !!b && typeof b == 'string') : null
}

/**
 * Ported from legacy `CollectionController` and `LibraryController.getCollectionsForLibrary`. A5 also adds playlists and feeds here.
 * Pre-mounted in `routes/api/index.ts` (S4).
 */
export function collectionsFeedsRoutes(deps: AppDeps): Hono<AppEnv> {
  const collections = deps.areas.collectionsFeeds.collections
  const emit = (userId: string, event: string, data: unknown) => deps.ports.realtime.clientEmitter(userId, event, data)

  /** Legacy `CollectionController.middleware`: the collection (404 also for an inaccessible library), then the permission for the method. */
  async function middleware(c: Context<AppEnv>): Promise<{ collection: CollectionRow | null } | Response> {
    const user = c.get('user')!
    const id = c.req.param('id')
    let collection: CollectionRow | null = null
    if (id) {
      collection = await collections.findById(id)
      if (!collection) return text(c, 'Collection not found', 404)
      if (!canAccessLibrary(user, collection.libraryId!)) {
        logger.warn(`[CollectionController] User "${user.username}" attempted to access collection ${collection.id} in inaccessible library ${collection.libraryId}`)
        return text(c, 'Collection not found', 404)
      }
    }
    // Users with update permission can remove books from collections
    const method = c.req.method
    const bookId = c.req.param('bookId')
    if (method === 'DELETE' && !bookId && !canDelete(user)) {
      logger.warn(`[CollectionController] User "${user.username}" attempted to delete without permission`)
      return sendStatus(c, 403)
    } else if ((method === 'PATCH' || method === 'POST' || (method === 'DELETE' && bookId)) && !canUpdate(user)) {
      logger.warn(`[CollectionController] User "${user.username}" attempted to update without permission`)
      return sendStatus(c, 403)
    }
    return { collection }
  }

  /** The middleware for a `:id` route, then the handler with the collection. */
  const withCollection = (handler: (c: Context<AppEnv>, collection: CollectionRow) => Promise<Response>) => async (c: Context<AppEnv>) => {
    const result = await middleware(c)
    return result instanceof Response ? result : handler(c, result.collection!)
  }

  return new Hono<AppEnv>()
    .get('/libraries/:id/collections', requireLibraryAccess, async (c) => {
      const query = qsQuery(c)
      if (query.include && typeof query.include !== 'string') return crash(c)
      const include = ((query.include as string) || '')
        .split(',')
        .map((v) => v.trim().toLowerCase())
        .filter((v) => !!v)
      // Legacy's library middleware writes `limit` and `page` back as numbers (`Number`, 0 for NaN); `requireLibraryAccess` only checks them.
      const limit = paging(query.limit)
      const page = paging(query.page)
      const payload = { results: [] as unknown[], total: 0, limit, page, sortBy: query.sort, sortDesc: query.desc === '1', filterBy: query.filter, minified: query.minified === '1', include: include.join(',') }

      // TODO (legacy): create paginated queries
      let list = await collections.getOldCollectionsJsonExpanded(c.get('user')!, c.get('library')!.id, include)
      payload.total = list.length
      if (limit) {
        const startIndex = page * limit
        list = list.slice(startIndex, startIndex + limit)
      }
      payload.results = list
      return json(c, payload)
    })
    .post('/collections', async (c) => {
      const guard = await middleware(c)
      if (guard instanceof Response) return guard
      const user = c.get('user')!
      const reqBody = c.get('body') || {}

      const nameCleaned = stripAllTags(reqBody.name)
      if (!nameCleaned || !reqBody.libraryId) return text(c, 'Invalid collection data', 400)
      if (reqBody.description && typeof reqBody.description !== 'string') return text(c, 'Invalid collection description', 400)
      if (!canAccessLibrary(user, reqBody.libraryId as string)) {
        logger.warn(`[CollectionController] User "${user.username}" attempted to create collection in inaccessible library ${reqBody.libraryId}`)
        return sendStatus(c, 403)
      }
      const libraryItemIds = bookIdsOf(reqBody)
      if (!libraryItemIds) return crash(c)
      if (!libraryItemIds.length) return text(c, 'Invalid collection data. No books', 400)

      // A non-string libraryId matches no item here (porting/collections-feeds.md).
      const libraryId = reqBody.libraryId
      const libraryItems = typeof libraryId === 'string' ? await collections.findBookItems(libraryItemIds, libraryId) : []
      if (libraryItems.length !== libraryItemIds.length) return text(c, 'Invalid collection data. Invalid books', 400)

      let newCollection: CollectionRow
      try {
        newCollection = collections.create({
          libraryId: libraryId as string,
          name: nameCleaned,
          description: (reqBody.description as string) || null,
          bookIds: libraryItemIds.map((id) => libraryItems.find((li) => li.id === id)!.mediaId!)
        })
      } catch (error) {
        logger.error('[CollectionController] create:', error)
        return text(c, 'Failed to create collection', 500)
      }

      const jsonExpanded = await collections.getOldJsonExpanded(newCollection, user)
      if (jsonExpanded) emit(user.id, 'collection_added', jsonExpanded)
      return json(c, jsonExpanded)
    })
    .get('/collections', async (c) => {
      const user = c.get('user')!
      const collectionsExpanded = await collections.getOldCollectionsJsonExpanded(user)
      return json(c, { collections: collectionsExpanded.filter((col) => canAccessLibrary(user, col.libraryId!)) })
    })
    .get(
      '/collections/:id',
      withCollection(async (c, collection) => {
        const includeEntities = includeOf(c)
        if (!includeEntities) return crash(c)
        const collectionExpanded = await collections.getOldJsonExpanded(collection, c.get('user')!, includeEntities)
        // This may happen if the user is restricted from all books
        if (!collectionExpanded) return sendStatus(c, 404)
        return json(c, collectionExpanded)
      })
    )
    .patch(
      '/collections/:id',
      withCollection(async (c, collection) => {
        const user = c.get('user')!
        const body = c.get('body')
        let wasUpdated = false

        // Update description and name if defined
        const collectionUpdatePayload: { name?: string; description?: string | null } = {}
        if (body.description !== undefined && body.description !== collection.description) {
          // Legacy writes whatever the body holds (a number is stored as text and echoed as sent).
          collectionUpdatePayload.description = body.description as string | null
          wasUpdated = true
        }
        if (body.name !== undefined && typeof body.name === 'string') {
          const nameCleaned = stripAllTags(body.name)
          if (nameCleaned !== collection.name) {
            collectionUpdatePayload.name = nameCleaned
            wasUpdated = true
          }
        }
        if (wasUpdated) collection = await collections.update(collection, collectionUpdatePayload)

        // If books array is passed in then update order in collection
        const order = body.books as { length?: unknown } | undefined | null
        if (order?.length) {
          const collectionBooks = await collections.getCollectionBooks(collection.id)
          // The sort comparator calls `findIndex` on it, which a non-array lacks (it runs only for two books or more).
          if (collectionBooks.length > 1 && !Array.isArray(order)) return crash(c)
          const indexOf = (libraryItemId: string | null) => (order as unknown[]).findIndex((lid) => lid === libraryItemId)
          collectionBooks.sort((a, b) => indexOf(a.libraryItemId) - indexOf(b.libraryItemId))
          const changes = collectionBooks.flatMap((cb, i) => (cb.order !== i + 1 ? [{ id: cb.id, order: i + 1 }] : []))
          if (changes.length) {
            collections.writeBooks(changes)
            collection = await collections.update(collection, {})
            wasUpdated = true
          }
        }

        const jsonExpanded = await collections.getOldJsonExpanded(collection, user)
        if (wasUpdated && jsonExpanded) emit(user.id, 'collection_updated', jsonExpanded)
        return json(c, jsonExpanded)
      })
    )
    .delete(
      '/collections/:id',
      withCollection(async (c, collection) => {
        const user = c.get('user')!
        const jsonExpanded = await collections.getOldJsonExpanded(collection, user)
        // Close rss feed - remove from db and emit socket event
        await deps.feeds.closeFeedForEntityId(collection.id)
        if (jsonExpanded) emit(user.id, 'collection_removed', jsonExpanded)
        await collections.delete(collection.id)
        return sendStatus(c, 200)
      })
    )
    .post(
      '/collections/:id/book',
      withCollection(async (c, collection) => {
        const user = c.get('user')!
        const id = c.get('body').id
        // A non-string id finds nothing here (porting/collections-feeds.md).
        const libraryItem = typeof id === 'string' ? await collections.findItem(id) : null
        if (!libraryItem) return text(c, 'Book not found', 404)
        if (libraryItem.libraryId !== collection.libraryId) return text(c, 'Book in different library', 400)

        const collectionBooks = await collections.getCollectionBooks(collection.id)
        if (collectionBooks.some((cb) => cb.bookId === libraryItem.mediaId)) return text(c, 'Book already in collection', 400)
        // A second add can pass the check above and hit the unique pair.
        if (!collections.addBooks(collection.id, [{ bookId: libraryItem.mediaId!, order: collectionBooks.length + 1 }])) return text(c, 'Book already in collection', 400)

        const jsonExpanded = await collections.getOldJsonExpanded(collection, user)
        if (jsonExpanded) emit(user.id, 'collection_updated', jsonExpanded)
        return json(c, jsonExpanded)
      })
    )
    .delete(
      '/collections/:id/book/:bookId',
      withCollection(async (c, collection) => {
        const user = c.get('user')!
        const libraryItem = await collections.findItem(c.req.param('bookId')!)
        if (!libraryItem) return sendStatus(c, 404)

        const collectionBooks = await collections.getCollectionBooks(collection.id)
        const collectionBookToRemove = collectionBooks.find((cb) => cb.bookId === libraryItem.mediaId)
        if (!collectionBookToRemove) return json(c, await collections.getOldJsonExpanded(collection, user))

        let order = 1
        const changes: Array<{ id: string; order: number }> = []
        for (const collectionBook of collectionBooks) {
          if (collectionBook.bookId === libraryItem.mediaId) continue
          if (collectionBook.order !== order) changes.push({ id: collectionBook.id, order })
          order++
        }
        collections.writeBooks(changes, [collectionBookToRemove.id])

        const jsonExpanded = await collections.getOldJsonExpanded(collection, user)
        if (jsonExpanded) emit(user.id, 'collection_updated', jsonExpanded)
        return json(c, jsonExpanded)
      })
    )
    .post(
      '/collections/:id/batch/add',
      withCollection(async (c, collection) => {
        const user = c.get('user')!
        const bookIdsToAdd = bookIdsOf(c.get('body'))
        if (!bookIdsToAdd) return crash(c)
        if (!bookIdsToAdd.length) return text(c, 'Invalid request body', 400)

        const libraryItems = await collections.findBookItems(bookIdsToAdd, collection.libraryId!)
        if (!libraryItems.length) return text(c, 'Invalid request body. No valid books', 400)

        const collectionBooks = await collections.getCollectionBooks(collection.id)
        let order = collectionBooks.length + 1
        const collectionBooksToAdd: Array<{ bookId: string; order: number }> = []
        for (const libraryItem of libraryItems) {
          if (!collectionBooks.some((cb) => cb.bookId === libraryItem.mediaId)) collectionBooksToAdd.push({ bookId: libraryItem.mediaId!, order: order++ })
          else logger.warn(`[CollectionController] addBatch: Library item ${libraryItem.id} already in collection`)
        }

        if (collectionBooksToAdd.length) collections.addBooks(collection.id, collectionBooksToAdd)
        const jsonExpanded = await collections.getOldJsonExpanded(collection, user)
        if (collectionBooksToAdd.length && jsonExpanded) emit(user.id, 'collection_updated', jsonExpanded)
        return json(c, jsonExpanded)
      })
    )
    .post(
      '/collections/:id/batch/remove',
      withCollection(async (c, collection) => {
        const user = c.get('user')!
        const bookIdsToRemove = bookIdsOf(c.get('body'))
        if (!bookIdsToRemove) return crash(c)
        if (!bookIdsToRemove.length) return text(c, 'Invalid request body', 500)

        const libraryItems = await collections.findItems(bookIdsToRemove)
        const collectionBooks = await collections.getCollectionBooks(collection.id)

        // Remove collection books and update order
        let order = 1
        const removed: string[] = []
        const changes: Array<{ id: string; order: number }> = []
        for (const collectionBook of collectionBooks) {
          let matched = false
          for (const li of libraryItems) {
            // Legacy loads the items with their book only: a podcast item's `media` is undefined and `li.media.id` throws.
            if (li.mediaType !== 'book') return crash(c)
            if (li.mediaId === collectionBook.bookId) {
              matched = true
              break
            }
          }
          if (matched) {
            removed.push(collectionBook.id)
            continue
          }
          if (collectionBook.order !== order) changes.push({ id: collectionBook.id, order })
          order++
        }
        const hasUpdated = removed.length > 0 || changes.length > 0
        if (hasUpdated) collections.writeBooks(changes, removed)

        const jsonExpanded = await collections.getOldJsonExpanded(collection, user)
        if (hasUpdated && jsonExpanded) emit(user.id, 'collection_updated', jsonExpanded)
        return json(c, jsonExpanded)
      })
    )
}
