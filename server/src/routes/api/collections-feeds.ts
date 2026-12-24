import { Hono, type Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { AppEnv } from '../../app'
import { canDelete, canUpdate, checkCanAccessLibraryItem } from '../../auth/item-access'
import { canAccessLibrary } from '../../auth/library-access'
import type { AppDeps } from '../../deps'
import { json } from '../../http/json'
import { errorPage } from '../../http/not-found'
import { requireLibraryAccess } from '../../http/permissions'
import { qsQuery } from '../../http/query'
import { sendStatus } from '../../http/send-status'
import { logger } from '../../lib/logger'
import { stripAllTags } from '../../lib/sanitize'
import type { PlaylistRow, UserRow } from '../../db/schema'
import { libraryItemToOldJSONExpanded, libraryItemToOldJSONMinified } from '../../serializers/library-item'
import { podcastEpisodeToOldJSONExpanded } from '../../serializers/podcast'
import type { PlaylistEntry } from '../../services/collections-feeds/playlists'
import { playlistJsonForUser } from '../../services/playlist-core'
import { isPodcastMedia } from '../../services/library-items'
import { bookIncludedAudioFiles } from '../../serializers/book'
import { feedToOldJSON, feedToOldJSONMinified } from '../../serializers/feed'
import type { FeedOptions } from '../../services/collections-feeds/feeds'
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

/** Legacy's Sequelize `findByPk`: null/undefined find nothing, a string or number is looked up, anything else throws. */
const isPrimaryKey = (id: unknown): boolean => id === null || id === undefined || typeof id === 'string' || typeof id === 'number'

/** A plain object (not null, not an array): Sequelize throws on one as a `where` value, and its validation refuses one for a TEXT column. */
const isPlainObject = (value: unknown): boolean => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Legacy's `create` catch: with an array `libraryId` the items are found through `IN (...)`, then Sequelize's create fails inside the
 * transaction and the handler answers its 500 text.
 */
function failedCreate(c: Context, logPrefix: string, message: string): Response {
  logger.error(logPrefix, new Error('libraryId is an array'))
  return text(c, message, 500)
}

const paging = (raw: unknown): number => (raw === undefined ? 0 : !isNaN(raw as number) ? Number(raw) : 0)

/** Legacy `(req.body.books || []).filter((b) => !!b && typeof b == 'string')`; null where `.filter` throws (a truthy non-array). */
function bookIdsOf(body: Record<string, unknown>): string[] | null {
  const books = body.books || []
  return Array.isArray(books) ? books.filter((b): b is string => !!b && typeof b == 'string') : null
}

type PlaylistItemInput = { libraryItemId: string; episodeId?: string }

/**
 * Legacy `create`'s item checks, run as written on the raw body (hence `any`): a TypeError here (a non-array `items`, a null entry)
 * is where legacy's handler throws; the caller turns it into the 500 page. A string is legacy's 400 message.
 */
function checkCreateItems(raw: any): string | { items: PlaylistItemInput[]; isPodcast: boolean; libraryItemIds: string[] } {
  const items = raw || []
  const isPodcast: boolean = items.some((i: any) => i.episodeId)
  const libraryItemIds = new Set<string>()
  for (const item of items) {
    if (!item.libraryItemId || typeof item.libraryItemId !== 'string') return 'Invalid playlist item'
    if (isPodcast && (!item.episodeId || typeof item.episodeId !== 'string')) return 'Invalid playlist item episodeId'
    else if (!isPodcast && item.episodeId) return 'Invalid playlist item episodeId'
    libraryItemIds.add(item.libraryItemId)
  }
  return { items, isPodcast, libraryItemIds: [...libraryItemIds] }
}

/** Legacy `update`'s items check, as written (a null entry throws: the caller answers the 500 page). */
const badUpdateItems = (items: any): boolean =>
  !!items && (!Array.isArray(items) || items.some((i: any) => !i.libraryItemId || typeof i.libraryItemId !== 'string' || (i.episodeId && typeof i.episodeId !== 'string')))

/** Legacy `addBatch` / `removeBatch` body check. */
const badBatchItems = (items: any): boolean =>
  !items?.length || !Array.isArray(items) || items.some((i: any) => !i?.libraryItemId || typeof i.libraryItemId !== 'string' || (i.episodeId && typeof i.episodeId !== 'string'))

/**
 * Ported from legacy `CollectionController` and `LibraryController.getCollectionsForLibrary`. A5 also adds playlists and feeds here.
 * Pre-mounted in `routes/api/index.ts` (S4).
 */
export function collectionsFeedsRoutes(deps: AppDeps): Hono<AppEnv> {
  const collections = deps.areas.collectionsFeeds.collections
  const playlists = deps.areas.collectionsFeeds.playlists
  const feedService = deps.areas.collectionsFeeds.feeds

  /** Legacy `RSSFeedController.middleware`: only admins (and root) manage feeds. */
  const withFeedAdmin = (handler: (c: Context<AppEnv>, body: Record<string, any>) => Promise<Response>) => async (c: Context<AppEnv>) => {
    const user = c.get('user')!
    if (user.type !== 'root' && user.type !== 'admin') {
      logger.error(`[RSSFeedController] Non-admin user "${user.username}" attempted to make a request to an RSS feed route`)
      return sendStatus(c, 403)
    }
    return handler(c, c.get('body') || {})
  }
  /** Legacy's request body check of the three open routes. */
  const badFeedBody = (reqBody: Record<string, any>): boolean => {
    if (!reqBody.serverAddress || !reqBody.slug || typeof reqBody.serverAddress !== 'string' || typeof reqBody.slug !== 'string') {
      logger.error(`[RSSFeedController] Invalid request body to open RSS feed`)
      return true
    }
    return false
  }
  const slugInUse = async (slug: string): Promise<boolean> => {
    if (!(await feedService.checkExistsBySlug(slug))) return false
    logger.error(`[RSSFeedController] Cannot open RSS feed because slug "${slug}" is already in use`)
    return true
  }
  /**
   * P2-R39: opening a collection or series feed publishes its books' audio at `/feed/<slug>`, so the admin must access the library
   * (legacy checks only the admin role; the item route's access check is its 403).
   */
  const deniedFeedLibrary = (user: UserRow, libraryId: string | null, what: string): boolean => {
    if (canAccessLibrary(user, libraryId!)) return false
    logger.error(`[RSSFeedController] User "${user.username}" attempted to open an RSS feed for ${what} in a library they don't have access to`)
    return true
  }
  /**
   * Legacy `openFeedFor*`, then its 500 when nothing was created. `getFeedOptionsFromReqOptions` assigns `preventIndexing` on a truthy
   * primitive `metadataDetails`, which throws in strict mode and exits the process (P2-R26): the request fails here, nothing written.
   */
  const openedFeed = async (c: Context<AppEnv>, reqBody: Record<string, any>, open: () => ReturnType<typeof feedService.openFeedForItem>, what: string) => {
    if (reqBody.metadataDetails && typeof reqBody.metadataDetails !== 'object') return crash(c)
    const feed = await open()
    if (!feed) {
      logger.error(`[RSSFeedController] Failed to open RSS feed for ${what}`)
      return text(c, 'Failed to open RSS feed', 500)
    }
    return json(c, { feed: feedToOldJSONMinified(feed) })
  }
  const emit = (userId: string, event: string, data: unknown) => deps.ports.realtime.clientEmitter(userId, event, data)

  /** Legacy `PlaylistController.middleware`: 404, then 403 for anyone but the owner, then 404 for an inaccessible library. */
  async function playlistMiddleware(c: Context<AppEnv>): Promise<PlaylistRow | Response> {
    const user = c.get('user')!
    const id = c.req.param('id')!
    const playlist = await playlists.findById(id)
    if (!playlist) return text(c, 'Playlist not found', 404)
    if (playlist.userId !== user.id) {
      logger.warn(`[PlaylistController] Playlist ${id} requested by user ${user.id} that is not the owner`)
      return sendStatus(c, 403)
    }
    if (!canAccessLibrary(user, playlist.libraryId!)) {
      logger.warn(`[PlaylistController] User "${user.username}" attempted to access playlist ${playlist.id} in inaccessible library ${playlist.libraryId}`)
      return text(c, 'Playlist not found', 404)
    }
    return playlist
  }
  const withPlaylist = (handler: (c: Context<AppEnv>, playlist: PlaylistRow) => Promise<Response>) => async (c: Context<AppEnv>) => {
    const result = await playlistMiddleware(c)
    return result instanceof Response ? result : handler(c, result)
  }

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
    .get('/libraries/:id/playlists', requireLibraryAccess, async (c) => {
      let playlistsForUser = await playlists.getOldPlaylistsForUserAndLibrary(c.get('user')!, c.get('library')!.id)
      const query = qsQuery(c)
      const payload = { results: [] as unknown[], total: playlistsForUser.length, limit: paging(query.limit), page: paging(query.page) }
      if (payload.limit) {
        const startIndex = payload.page * payload.limit
        playlistsForUser = playlistsForUser.slice(startIndex, startIndex + payload.limit)
      }
      payload.results = playlistsForUser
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

      const libraryId = reqBody.libraryId
      if (isPlainObject(libraryId)) return crash(c)
      const libraryItems = typeof libraryId === 'string' || Array.isArray(libraryId) ? await collections.findBookItems(libraryItemIds, libraryId) : []
      if (libraryItems.length !== libraryItemIds.length) return text(c, 'Invalid collection data. Invalid books', 400)
      if (Array.isArray(libraryId)) return failedCreate(c, '[CollectionController] create:', 'Failed to create collection')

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
        if (wasUpdated) {
          // Sequelize's validation refuses an object or array for the TEXT column and the update throws, before anything is written.
          if (isPlainObject(collectionUpdatePayload.description) || Array.isArray(collectionUpdatePayload.description)) return crash(c)
          collection = await collections.update(collection, collectionUpdatePayload)
        }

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
        if (!isPrimaryKey(id)) return crash(c)
        const libraryItem = id === null || id === undefined ? null : await collections.findItem(String(id))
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
    .post('/playlists', async (c) => {
      const user = c.get('user')!
      const reqBody = c.get('body') || {}

      const nameCleaned = stripAllTags(reqBody.name)
      if (!nameCleaned || !reqBody.libraryId) return text(c, 'Invalid playlist data', 400)
      if (reqBody.description && typeof reqBody.description !== 'string') return text(c, 'Invalid playlist description', 400)
      if (!canAccessLibrary(user, reqBody.libraryId as string)) {
        logger.warn(`[PlaylistController] User "${user.username}" attempted to create playlist in inaccessible library ${reqBody.libraryId}`)
        return sendStatus(c, 403)
      }
      let checked: ReturnType<typeof checkCreateItems>
      try {
        checked = checkCreateItems(reqBody.items)
      } catch {
        return crash(c)
      }
      if (typeof checked === 'string') return text(c, checked, 400)
      const { items, isPodcast, libraryItemIds } = checked

      const libraryId = reqBody.libraryId
      if (isPlainObject(libraryId)) return crash(c)
      const libraryItems = typeof libraryId === 'string' || Array.isArray(libraryId) ? await playlists.findItems(libraryItemIds, { libraryId, mediaType: isPodcast ? 'podcast' : 'book' }) : []
      if (libraryItems.length !== libraryItemIds.length) return text(c, 'Invalid playlist data. Invalid items', 400)
      if (isPodcast) {
        const podcastEpisodeIds = items.map((i) => i.episodeId!)
        if ((await playlists.countEpisodes(podcastEpisodeIds)) !== podcastEpisodeIds.length) return text(c, 'Invalid playlist data. Invalid podcast episodes', 400)
      }

      if (Array.isArray(libraryId)) return failedCreate(c, '[PlaylistController] create:', 'Failed to create playlist')
      try {
        const newPlaylist = playlists.create({
          // A number or boolean is stored as given, as Sequelize does.
          libraryId: libraryId as string,
          userId: user.id,
          name: nameCleaned,
          description: (reqBody.description as string) || null,
          entries: items.map((item): PlaylistEntry => ({ mediaItemId: item.episodeId || libraryItems.find((li) => li.id === item.libraryItemId)!.mediaId!, mediaItemType: item.episodeId ? 'podcastEpisode' : 'book' }))
        })
        const jsonExpanded = playlistJsonForUser(await playlists.getExpanded(newPlaylist), user)
        emit(newPlaylist.userId!, 'playlist_added', jsonExpanded)
        return json(c, jsonExpanded)
      } catch (error) {
        logger.error('[PlaylistController] create:', error)
        return text(c, 'Failed to create playlist', 500)
      }
    })
    .get('/playlists', async (c) => {
      const user = c.get('user')!
      const playlistsForUser = await playlists.getOldPlaylistsForUserAndLibrary(user)
      return json(c, { playlists: playlistsForUser.filter((p) => canAccessLibrary(user, p.libraryId!)) })
    })
    .get(
      '/playlists/:id',
      withPlaylist(async (c, playlist) => json(c, playlistJsonForUser(await playlists.getExpanded(playlist), c.get('user')!)))
    )
    .patch(
      '/playlists/:id',
      withPlaylist(async (c, playlist) => {
        const user = c.get('user')!
        const reqBody = c.get('body') || {}
        if (reqBody.libraryId || reqBody.userId) return text(c, 'Invalid playlist data. Cannot update libraryId or userId', 400)
        if (reqBody.name && typeof reqBody.name !== 'string') return text(c, 'Invalid playlist name', 400)
        if (reqBody.description && typeof reqBody.description !== 'string') return text(c, 'Invalid playlist description', 400)
        let badItems: boolean
        try {
          badItems = badUpdateItems(reqBody.items)
        } catch {
          return crash(c)
        }
        if (badItems) return text(c, 'Invalid playlist items', 400)

        const playlistUpdatePayload: { name?: string; description?: string | null } = {}
        const nameCleaned = stripAllTags(reqBody.name)
        if (nameCleaned) playlistUpdatePayload.name = nameCleaned
        if (reqBody.description !== undefined) playlistUpdatePayload.description = (reqBody.description as string) || null

        // Update name and description: Sequelize saves only the keys whose value changed.
        let wasUpdated = false
        const changed = Object.fromEntries(Object.entries(playlistUpdatePayload).filter(([key, value]) => value !== playlist[key as keyof typeof playlistUpdatePayload]))
        if (Object.keys(changed).length) {
          playlist = await playlists.update(playlist, changed)
          logger.debug(`[PlaylistController] Updated playlist ${playlist.id} keys [${Object.keys(changed).join(',')}]`)
          wasUpdated = true
        }

        // If array of items is set then update order of playlist media items
        const items = reqBody.items as PlaylistItemInput[] | undefined
        if (items?.length) {
          const libraryItemIds = [...new Set(items.map((i) => i.libraryItemId))]
          const libraryItems = await playlists.findItems(libraryItemIds)
          if (libraryItems.length !== libraryItemIds.length) return text(c, 'Invalid playlist items. Items not found', 400)
          const existingPlaylistMediaItems = await playlists.getEntries(playlist.id)
          if (existingPlaylistMediaItems.length !== items.length) return text(c, 'Invalid playlist items. Length mismatch', 400)

          const newMediaItemIdOrder = items.map((item) => item.episodeId || libraryItems.find((li) => li.id === item.libraryItemId)!.mediaId)
          const indexOf = (mediaItemId: string | null) => newMediaItemIdOrder.findIndex((i) => i === mediaItemId)
          existingPlaylistMediaItems.sort((a, b) => indexOf(a.mediaItemId) - indexOf(b.mediaItemId))
          const changes = existingPlaylistMediaItems.flatMap((pmi, index) => (pmi.order !== index + 1 ? [{ id: pmi.id, order: index + 1 }] : []))
          if (changes.length) {
            playlists.writeEntries(changes)
            wasUpdated = true
          }
        }

        const jsonExpanded = playlistJsonForUser(await playlists.getExpanded(playlist), user)
        if (wasUpdated) emit(playlist.userId!, 'playlist_updated', jsonExpanded)
        return json(c, jsonExpanded)
      })
    )
    .delete(
      '/playlists/:id',
      withPlaylist(async (c, playlist) => {
        const jsonExpanded = playlistJsonForUser(await playlists.getExpanded(playlist), c.get('user')!)
        await playlists.delete(playlist.id)
        emit(jsonExpanded.userId!, 'playlist_removed', jsonExpanded)
        return sendStatus(c, 200)
      })
    )
    .post(
      '/playlists/:id/item',
      withPlaylist(async (c, playlist) => {
        const user = c.get('user')!
        const itemToAdd = c.get('body') || {}
        if (!itemToAdd.libraryItemId) return text(c, 'Request body has no libraryItemId', 400)

        if (!isPrimaryKey(itemToAdd.libraryItemId)) return crash(c)
        const libraryItem = await deps.libraryItems.getExpandedById(String(itemToAdd.libraryItemId))
        if (!libraryItem) return text(c, 'Library item not found', 400)
        if (libraryItem.libraryId !== playlist.libraryId) return text(c, 'Library item in different library', 400)
        const episodeId = itemToAdd.episodeId as string | undefined
        const media = libraryItem.media
        if ((episodeId && !isPodcastMedia(media)) || (isPodcastMedia(media) && !episodeId)) return text(c, 'Invalid item to add for this library type', 400)
        const episode = episodeId && isPodcastMedia(media) ? media.podcastEpisodes.find((pe) => pe.id === episodeId) : undefined
        if (episodeId && !episode) return text(c, 'Episode not found in library item', 400)

        const expanded = await playlists.getExpanded(playlist)
        // Legacy `checkHasMediaItem`: by episode id, else by the book entries' item (an episode entry has no `libraryItem` there and throws).
        for (const pmi of expanded.playlistMediaItems) {
          if (episodeId ? pmi.mediaItemId === episodeId : pmi.mediaItemType === 'book' && pmi.libraryItem.id === itemToAdd.libraryItemId) return text(c, 'Item already in playlist', 400)
          if (!episodeId && pmi.mediaItemType !== 'book') return crash(c)
        }

        const jsonExpanded = playlistJsonForUser(expanded, user)
        playlists.addEntries(playlist.id, [{ mediaItemId: episodeId || media.id, mediaItemType: episodeId ? 'podcastEpisode' : 'book', order: expanded.playlistMediaItems.length + 1 }])

        // Add the new item to the old json expanded to prevent having to fully reload the playlist media items
        if (checkCanAccessLibraryItem(user, libraryItem)) {
          jsonExpanded.items.push(
            episode
              ? { episodeId: episode.id, episode: podcastEpisodeToOldJSONExpanded(episode, libraryItem.id), libraryItemId: libraryItem.id, libraryItem: libraryItemToOldJSONMinified(libraryItem) }
              : { libraryItemId: libraryItem.id, libraryItem: libraryItemToOldJSONExpanded(libraryItem) }
          )
        }
        emit(jsonExpanded.userId!, 'playlist_updated', jsonExpanded)
        return json(c, jsonExpanded)
      })
    )
    .delete(
      '/playlists/:id/item/:libraryItemId/:episodeId?',
      withPlaylist(async (c, playlist) => {
        const user = c.get('user')!
        const expanded = await playlists.getExpanded(playlist)
        const episodeId = c.req.param('episodeId')
        const libraryItemId = c.req.param('libraryItemId')
        const entries = expanded.playlistMediaItems
        const playlistMediaItem = episodeId ? entries.find((pmi) => pmi.mediaItemId === episodeId) : entries.find((pmi) => pmi.mediaItemType === 'book' && pmi.libraryItem.id === libraryItemId)
        if (!playlistMediaItem) return text(c, 'Media item not found in playlist', 404)

        const remaining = entries.filter((pmi) => pmi.id !== playlistMediaItem.id)
        playlists.writeEntries(
          remaining.flatMap((pmi, index) => (pmi.order !== index + 1 ? [{ id: pmi.id, order: index + 1 }] : [])),
          [playlistMediaItem.id]
        )

        const jsonExpanded = playlistJsonForUser({ ...expanded, playlistMediaItems: remaining }, user)
        // Playlist is removed when there are no items (counted before the user filter, like legacy's unfiltered JSON)
        if (!remaining.length) {
          logger.info(`[PlaylistController] Playlist "${jsonExpanded.name}" has no more items - removing it`)
          await playlists.delete(playlist.id)
          emit(jsonExpanded.userId!, 'playlist_removed', jsonExpanded)
        } else {
          emit(jsonExpanded.userId!, 'playlist_updated', jsonExpanded)
        }
        return json(c, jsonExpanded)
      })
    )
    .post(
      '/playlists/:id/batch/add',
      withPlaylist(async (c, playlist) => {
        const user = c.get('user')!
        const body = c.get('body')
        if (badBatchItems(body.items)) return text(c, 'Invalid request body items', 400)
        const items = body.items as PlaylistItemInput[]

        // Find all library items
        const libraryItemIds = new Set(items.map((i) => i.libraryItemId).filter((i) => i))
        const libraryItems = await deps.libraryItems.findAllExpandedWhere({ ids: [...libraryItemIds], libraryId: playlist.libraryId! })
        if (libraryItems.length !== libraryItemIds.size) return text(c, 'Invalid request body items', 400)

        const expanded = await playlists.getExpanded(playlist)
        const jsonExpanded = playlistJsonForUser(expanded, user)
        const mediaItemsToAdd: Array<PlaylistEntry & { order: number }> = []
        let order = expanded.playlistMediaItems.length + 1
        for (const item of items) {
          const libraryItem = libraryItems.find((li) => li.id === item.libraryItemId)!
          const mediaItemId = item.episodeId || libraryItem.media.id
          // Already exists in playlist
          if (expanded.playlistMediaItems.some((pmi) => pmi.mediaItemId === mediaItemId)) continue
          mediaItemsToAdd.push({ mediaItemId, mediaItemType: item.episodeId ? 'podcastEpisode' : 'book', order: order++ })

          const visible = checkCanAccessLibraryItem(user, libraryItem)
          if (item.episodeId) {
            // Legacy reads `media.podcastEpisodes.find(...).toOldJSONExpanded`: a book, or an episode not of this item, throws before anything is written.
            const episode = isPodcastMedia(libraryItem.media) ? libraryItem.media.podcastEpisodes.find((ep) => ep.id === item.episodeId) : undefined
            if (!episode) return crash(c)
            if (visible) jsonExpanded.items.push({ episodeId: item.episodeId, episode: podcastEpisodeToOldJSONExpanded(episode, libraryItem.id), libraryItemId: libraryItem.id, libraryItem: libraryItemToOldJSONMinified(libraryItem) })
          } else if (visible) {
            jsonExpanded.items.push({ libraryItemId: libraryItem.id, libraryItem: libraryItemToOldJSONExpanded(libraryItem) })
          }
        }

        if (mediaItemsToAdd.length) {
          playlists.addEntries(playlist.id, mediaItemsToAdd)
          emit(playlist.userId!, 'playlist_updated', jsonExpanded)
        }
        return json(c, jsonExpanded)
      })
    )
    .post(
      '/playlists/:id/batch/remove',
      withPlaylist(async (c, playlist) => {
        const user = c.get('user')!
        const body = c.get('body')
        if (badBatchItems(body.items)) return text(c, 'Invalid request body items', 400)

        const expanded = await playlists.getExpanded(playlist)
        let entries = expanded.playlistMediaItems
        const removed: string[] = []
        for (const item of body.items as PlaylistItemInput[]) {
          const playlistMediaItem = item.episodeId ? entries.find((pmi) => pmi.mediaItemId === item.episodeId) : entries.find((pmi) => pmi.mediaItemType === 'book' && pmi.libraryItem.id === item.libraryItemId)
          if (!playlistMediaItem) {
            logger.warn(`[PlaylistController] Playlist item not found in playlist ${playlist.id}`, item)
            continue
          }
          removed.push(playlistMediaItem.id)
          entries = entries.filter((pmi) => pmi.id !== playlistMediaItem.id)
        }
        if (removed.length) playlists.writeEntries([], removed)

        const jsonExpanded = playlistJsonForUser({ ...expanded, playlistMediaItems: entries }, user)
        if (removed.length) {
          // Playlist is removed when there are no items
          if (!entries.length) {
            logger.info(`[PlaylistController] Playlist "${playlist.name}" has no more items - removing it`)
            await playlists.delete(playlist.id)
            emit(jsonExpanded.userId!, 'playlist_removed', jsonExpanded)
          } else {
            emit(jsonExpanded.userId!, 'playlist_updated', jsonExpanded)
          }
        }
        return json(c, jsonExpanded)
      })
    )
    // Legacy registers this after `/playlists/:id/item`, which therefore wins for a collection id of "item".
    .post('/playlists/collection/:collectionId', async (c) => {
      const user = c.get('user')!
      const collection = await collections.findById(c.req.param('collectionId'))
      if (!collection) return text(c, 'Collection not found', 404)
      if (!canAccessLibrary(user, collection.libraryId!)) {
        logger.warn(`[PlaylistController] User "${user.username}" attempted to create playlist from collection ${collection.id} in inaccessible library ${collection.libraryId}`)
        return text(c, 'Collection not found', 404)
      }
      // Expand collection to get library items
      const collectionExpanded = await collections.getOldJsonExpanded(collection, user)
      // This can happen if the user has no access to all items in collection
      if (!collectionExpanded) return text(c, 'Collection not found', 404)
      // Playlists cannot be empty
      if (!collectionExpanded.books.length) return text(c, 'Collection has no books', 400)

      try {
        const playlist = playlists.create({
          userId: user.id,
          libraryId: collection.libraryId!,
          name: collection.name!,
          description: collection.description || null,
          entries: collectionExpanded.books.map((libraryItem): PlaylistEntry => ({ mediaItemId: libraryItem.media.id, mediaItemType: 'book' }))
        })
        const jsonExpanded = playlistJsonForUser(await playlists.getExpanded(playlist), user)
        emit(playlist.userId!, 'playlist_added', jsonExpanded)
        return json(c, jsonExpanded)
      } catch (error) {
        logger.error('[PlaylistController] createFromCollection:', error)
        return text(c, 'Failed to create playlist', 500)
      }
    })
    .get(
      '/feeds',
      withFeedAdmin(async (c) => {
        const allFeeds = await feedService.getFeeds()
        return json(c, { feeds: allFeeds.map(feedToOldJSON), minified: allFeeds.map(feedToOldJSONMinified) })
      })
    )
    .post(
      '/feeds/item/:itemId/open',
      withFeedAdmin(async (c, reqBody) => {
        const user = c.get('user')!
        const itemExpanded = await deps.libraryItems.getExpandedById(c.req.param('itemId')!)
        if (!itemExpanded) return sendStatus(c, 404)
        if (!checkCanAccessLibraryItem(user, itemExpanded)) {
          logger.error(`[RSSFeedController] User "${user.username}" attempted to open an RSS feed for item "${itemExpanded.media.title}" that they don't have access to`)
          return sendStatus(c, 403)
        }
        if (badFeedBody(reqBody)) return text(c, 'Invalid request body', 400)
        const media = itemExpanded.media
        if (isPodcastMedia(media) ? !media.podcastEpisodes.length : !bookIncludedAudioFiles(media).length) {
          logger.error(`[RSSFeedController] Cannot open RSS feed for item "${media.title}" because it has no audio tracks`)
          return text(c, 'Item has no audio tracks', 400)
        }
        if (await slugInUse(reqBody.slug)) return text(c, 'Slug already in use', 400)
        return openedFeed(c, reqBody, () => feedService.openFeedForItem(user.id, itemExpanded, reqBody as FeedOptions), `item "${media.title}"`)
      })
    )
    .post(
      '/feeds/collection/:collectionId/open',
      withFeedAdmin(async (c, reqBody) => {
        const user = c.get('user')!
        if (badFeedBody(reqBody)) return text(c, 'Invalid request body', 400)
        if (await slugInUse(reqBody.slug)) return text(c, 'Slug already in use', 400)
        const expanded = await collections.getCollectionExpandedById(c.req.param('collectionId')!)
        if (!expanded) return sendStatus(c, 404)
        if (deniedFeedLibrary(user, expanded.collection.libraryId, `collection "${expanded.collection.name}"`)) return sendStatus(c, 403)
        // P2-R41: the feed holds only the books the admin may open (legacy published every book of the collection).
        const items = expanded.items.filter((item) => !isPodcastMedia(item.media) && checkCanAccessLibraryItem(user, item)) as Parameters<typeof feedService.openFeedForCollection>[1]['items']
        if (!items.some((item) => bookIncludedAudioFiles(item.media).length)) {
          logger.error(`[RSSFeedController] Cannot open RSS feed for collection "${expanded.collection.name}" because it has no audio tracks`)
          return text(c, 'Collection has no audio tracks', 400)
        }
        return openedFeed(c, reqBody, () => feedService.openFeedForCollection(user.id, { collection: expanded.collection, items }, reqBody as FeedOptions), `collection "${expanded.collection.name}"`)
      })
    )
    .post(
      '/feeds/series/:seriesId/open',
      withFeedAdmin(async (c, reqBody) => {
        const user = c.get('user')!
        if (badFeedBody(reqBody)) return text(c, 'Invalid request body', 400)
        if (await slugInUse(reqBody.slug)) return text(c, 'Slug already in use', 400)
        const expanded = await feedService.getSeriesExpandedById(c.req.param('seriesId')!)
        if (!expanded) return sendStatus(c, 404)
        if (deniedFeedLibrary(user, expanded.series.libraryId, `series "${expanded.series.name}"`)) return sendStatus(c, 403)
        // P2-R41: the feed holds only the books the admin may open (legacy published every book of the series).
        const items = expanded.items.filter((item) => checkCanAccessLibraryItem(user, item))
        if (!items.some((item) => bookIncludedAudioFiles(item.media).length)) {
          logger.error(`[RSSFeedController] Cannot open RSS feed for series "${expanded.series.name}" because it has no audio tracks`)
          return text(c, 'Series has no audio tracks', 400)
        }
        return openedFeed(c, reqBody, () => feedService.openFeedForSeries(user.id, { series: expanded.series, items }, reqBody as FeedOptions), `series "${expanded.series.name}"`)
      })
    )
    .post(
      '/feeds/:id/close',
      withFeedAdmin(async (c) => {
        const feed = await feedService.findById(c.req.param('id')!)
        if (!feed) {
          logger.error(`[RSSFeedController] Cannot close RSS feed because feed "${c.req.param('id')}" does not exist`)
          return sendStatus(c, 404)
        }
        await feedService.closeFeed(feed)
        return sendStatus(c, 200)
      })
    )
}
