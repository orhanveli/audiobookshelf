import { and, asc, eq, getTableColumns, inArray, sql } from 'drizzle-orm'
import type { Db } from '../../db'
import { collectionBooks, collections, feeds, libraryItems, type FeedRow, type UserRow } from '../../db/schema'
import { collectionToOldJSONExpanded, type CollectionRow } from '../../serializers/collection'
import { feedToOldJSON } from '../../serializers/feed'
import { feedAccess } from '../feed-access'
import { loadMedia, type LibraryItemExpanded } from '../library-items'

export type { CollectionRow }
export type CollectionBookRow = typeof collectionBooks.$inferSelect
export type CollectionJsonExpanded = NonNullable<ReturnType<typeof collectionToOldJSONExpanded>> & { rssFeed?: ReturnType<typeof feedToOldJSON> }

const rowid = (table: object) => sql<number>`${table}.rowid`

/** Sequelize's `where: { libraryId }`: an array is `IN (...)` (only its strings can match a uuid; an empty one matches nothing). */
export const libraryIdWhere = (libraryId: string | unknown[]) => {
  if (!Array.isArray(libraryId)) return eq(libraryItems.libraryId, libraryId)
  const ids = libraryId.filter((id): id is string => typeof id === 'string')
  return ids.length ? inArray(libraryItems.libraryId, ids) : sql`0`
}

/** Legacy `models/Collection.js` and the collection writes of `CollectionController`: queries only, the route does the HTTP. */
export class CollectionService {
  private readonly db: Db

  constructor({ db }: { db: Db }) {
    this.db = db
  }

  async findById(id: string): Promise<CollectionRow | null> {
    return (await this.db.select().from(collections).where(eq(collections.id, id)).limit(1))[0] ?? null
  }

  /** Legacy `getBooksExpandedWithLibraryItem`: the books' library items by `collectionBooks.order`. */
  async getItems(collectionId: string): Promise<LibraryItemExpanded[]> {
    const links = await this.db.select({ bookId: collectionBooks.bookId }).from(collectionBooks).where(eq(collectionBooks.collectionId, collectionId)).orderBy(asc(collectionBooks.order), asc(rowid(collectionBooks)))
    return this.itemsForBooks(links.map((l) => l.bookId!))
  }

  /** Legacy `Collection.getExpandedById` (`models/Collection.js:118`): the collection and its books, no user filter. */
  async getCollectionExpandedById(collectionId: string): Promise<{ collection: CollectionRow; items: LibraryItemExpanded[] } | null> {
    const collection = await this.findById(collectionId)
    return collection ? { collection, items: await this.getItems(collection.id) } : null
  }

  /** Legacy `Collection.getOldJsonExpanded(user, include)`: null when the user may see none of its books. */
  async getOldJsonExpanded(collection: CollectionRow, user: UserRow | null, include: string[] = []): Promise<CollectionJsonExpanded | null> {
    const json: CollectionJsonExpanded | null = collectionToOldJSONExpanded(collection, await this.getItems(collection.id), user)
    if (json && include.includes('rssfeed')) {
      const feed = (await this.feedsFor([collection.id], user))[0]
      if (feed) json.rssFeed = feedToOldJSON(feed)
    }
    return json
  }

  /**
   * Legacy `Collection.getOldCollectionsJsonExpanded` (`models/Collection.js:34`): every collection (of `libraryId` if given), filtered
   * for the user like `getOldJsonExpanded`. Legacy's only ORDER BY is `collectionBooks.order` over the joined rows, so a collection
   * comes where its first book row sorts (one without books first: NULL sorts first in SQLite).
   */
  async getOldCollectionsJsonExpanded(user: UserRow | null, libraryId?: string, include: string[] = []): Promise<CollectionJsonExpanded[]> {
    const rows = await this.db
      .select({ collection: collections, bookId: collectionBooks.bookId })
      .from(collections)
      .leftJoin(collectionBooks, eq(collectionBooks.collectionId, collections.id))
      .where(libraryId === undefined ? undefined : eq(collections.libraryId, libraryId))
      .orderBy(asc(collectionBooks.order))
    const byId = new Map<string, { collection: CollectionRow; bookIds: string[] }>()
    for (const { collection, bookId } of rows) {
      const entry = byId.get(collection.id) ?? byId.set(collection.id, { collection, bookIds: [] }).get(collection.id)!
      if (bookId) entry.bookIds.push(bookId)
    }
    const items = new Map((await this.itemsForBooks([...byId.values()].flatMap((e) => e.bookIds))).map((item) => [item.mediaId!, item]))
    const feedRows = include.includes('rssfeed') ? await this.feedsFor([...byId.keys()], user) : []

    const result: CollectionJsonExpanded[] = []
    for (const { collection, bookIds } of byId.values()) {
      const json: CollectionJsonExpanded | null = collectionToOldJSONExpanded(collection, bookIds.flatMap((id) => items.get(id) ?? []), user)
      if (!json) continue
      const feed = feedRows.find((f) => f.entityId === collection.id)
      if (feed) json.rssFeed = feedToOldJSON(feed)
      result.push(json)
    }
    return result
  }

  /**
   * Library items (id, mediaId) among `ids` that are books of `libraryId` (legacy `findAll` with `mediaType: 'book'`). Legacy has no
   * ORDER BY; with its startup `ANALYZE` the fixture plans through the (libraryId, mediaType) index, i.e. rowid order, kept here (porting/collections-feeds.md).
   */
  findBookItems(ids: string[], libraryId: string | unknown[]): Promise<Array<{ id: string; mediaId: string | null }>> {
    return this.db
      .select({ id: libraryItems.id, mediaId: libraryItems.mediaId })
      .from(libraryItems)
      .where(and(inArray(libraryItems.id, ids), libraryIdWhere(libraryId), eq(libraryItems.mediaType, 'book')))
      .orderBy(asc(rowid(libraryItems)))
  }

  async findItem(id: string): Promise<{ id: string; libraryId: string | null; mediaId: string | null; mediaType: string | null } | null> {
    return (await this.db.select({ id: libraryItems.id, libraryId: libraryItems.libraryId, mediaId: libraryItems.mediaId, mediaType: libraryItems.mediaType }).from(libraryItems).where(eq(libraryItems.id, id)).limit(1))[0] ?? null
  }

  /** Library items among `ids`, in rowid order like `findBookItems`. */
  findItems(ids: string[]): Promise<Array<{ id: string; mediaId: string | null; mediaType: string | null }>> {
    return this.db.select({ id: libraryItems.id, mediaId: libraryItems.mediaId, mediaType: libraryItems.mediaType }).from(libraryItems).where(inArray(libraryItems.id, ids)).orderBy(asc(rowid(libraryItems)))
  }

  /** Legacy `getCollectionBooks({ order: [['order', 'ASC']] })`, each with its book's library item id (null without one). */
  getCollectionBooks(collectionId: string): Promise<Array<CollectionBookRow & { libraryItemId: string | null }>> {
    return this.db
      .select({ ...getTableColumns(collectionBooks), libraryItemId: libraryItems.id })
      .from(collectionBooks)
      .leftJoin(libraryItems, and(eq(libraryItems.mediaId, collectionBooks.bookId), eq(libraryItems.mediaType, 'book')))
      .where(eq(collectionBooks.collectionId, collectionId))
      .orderBy(asc(collectionBooks.order), asc(rowid(collectionBooks)))
  }

  /** Legacy `create`'s transaction: the collection, then one `collectionBooks` row per book in the given order. */
  create(input: { libraryId: string; name: string; description: string | null; bookIds: string[] }): CollectionRow {
    const now = new Date()
    const collection: CollectionRow = { id: crypto.randomUUID(), name: input.name, description: input.description, createdAt: now, updatedAt: now, libraryId: input.libraryId }
    this.db.transaction(
      (tx) => {
        tx.insert(collections).values(collection).run()
        const linkedAt = new Date()
        tx.insert(collectionBooks).values(input.bookIds.map((bookId, index) => ({ id: crypto.randomUUID(), collectionId: collection.id, bookId, order: index + 1, createdAt: linkedAt }))).run()
      },
      { behavior: 'immediate' }
    )
    return collection
  }

  /** Legacy `collection.update(payload)` / `changed('updatedAt', true); save()`: the fields plus a new `updatedAt`; returns the row as legacy's instance holds it. */
  async update(collection: CollectionRow, payload: Partial<Pick<CollectionRow, 'name' | 'description'>>): Promise<CollectionRow> {
    const updated = { ...collection, ...payload, updatedAt: new Date() }
    await this.db.update(collections).set({ ...payload, updatedAt: updated.updatedAt }).where(eq(collections.id, collection.id))
    return updated
  }

  /** Removes the listed `collectionBooks` rows and writes the new orders, in one transaction (legacy destroys and updates them one by one). */
  writeBooks(orders: Array<{ id: string; order: number }>, removeIds: string[] = []): void {
    this.db.transaction(
      (tx) => {
        if (removeIds.length) tx.delete(collectionBooks).where(inArray(collectionBooks.id, removeIds)).run()
        for (const { id, order } of orders) tx.update(collectionBooks).set({ order }).where(eq(collectionBooks.id, id)).run()
      },
      { behavior: 'immediate' }
    )
  }

  /**
   * Legacy `collectionBookModel.create` / `bulkCreate(..., { ignoreDuplicates: true })`. A pair already in the collection is skipped;
   * false when nothing was inserted (legacy's single create hits the unique constraint there).
   */
  addBooks(collectionId: string, links: Array<{ bookId: string; order: number }>): boolean {
    const now = new Date()
    const values = links.map((l) => ({ id: crypto.randomUUID(), collectionId, bookId: l.bookId, order: l.order, createdAt: now }))
    return this.db.insert(collectionBooks).values(values).onConflictDoNothing().returning({ id: collectionBooks.id }).all().length > 0
  }

  /** Legacy `collection.destroy()`: its `collectionBooks` go with it (ON DELETE CASCADE). */
  async delete(collectionId: string): Promise<void> {
    await this.db.delete(collections).where(eq(collections.id, collectionId))
  }

  /** The book items of `bookIds`, in that order; a book without a library item row is left out (legacy would throw on it). */
  private async itemsForBooks(bookIds: string[]): Promise<LibraryItemExpanded[]> {
    if (!bookIds.length) return []
    const rows = await this.db.select().from(libraryItems).where(and(inArray(libraryItems.mediaId, [...new Set(bookIds)]), eq(libraryItems.mediaType, 'book')))
    const media = await loadMedia(this.db, rows)
    const byBookId = new Map<string, LibraryItemExpanded>()
    for (const row of rows) {
      const loaded = media.get(row.id)
      if (loaded) byBookId.set(row.mediaId!, { ...row, media: loaded.media })
    }
    return bookIds.flatMap((id) => byBookId.get(id) ?? [])
  }

  /** Legacy `collection.getFeeds()` (scope `entityType: 'collection'`), without episodes; only those the user may learn of (`feedAccess`). */
  private async feedsFor(collectionIds: string[], user: UserRow | null): Promise<FeedRow[]> {
    if (!collectionIds.length) return []
    const rows = await this.db.select().from(feeds).where(and(inArray(feeds.entityId, collectionIds), eq(feeds.entityType, 'collection')))
    const mayLearn = await feedAccess(this.db, rows)
    return user ? rows.filter((feed) => mayLearn(feed, user)) : rows
  }
}
