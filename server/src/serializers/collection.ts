import { checkCanAccessLibraryItem } from '../auth/item-access'
import type { collections, UserRow } from '../db/schema'
import type { LibraryItemExpanded } from '../services/library-items'
import { libraryItemToOldJSONExpanded } from './library-item'

// Legacy `models/Collection.js`. Key order is part of the contract with clients and the parity suite.

export type CollectionRow = typeof collections.$inferSelect

/** Legacy `Collection.toOldJSON`. */
export function collectionToOldJSON(collection: CollectionRow, libraryItemIds: string[] = []) {
  return {
    id: collection.id,
    libraryId: collection.libraryId,
    name: collection.name,
    description: collection.description,
    books: [...libraryItemIds],
    lastUpdate: collection.updatedAt.valueOf(),
    createdAt: collection.createdAt.valueOf()
  }
}

/**
 * Legacy `Collection.getOldJsonExpanded` / `toOldJSONExpanded`: `items` are the collection's books (by `collectionBooks.order`).
 * With a user, the books they may not access are dropped, and a collection whose books are all hidden is null (an empty one stays).
 * Legacy checks tags only for a tagged book, so an allow-list user saw untagged books; here it is the full item check (porting/collections-feeds.md).
 */
export function collectionToOldJSONExpanded(collection: CollectionRow, items: LibraryItemExpanded[], user?: UserRow | null) {
  const visible = user ? items.filter((item) => checkCanAccessLibraryItem(user, item)) : items
  if (!visible.length && items.length) return null
  return { ...collectionToOldJSON(collection), books: visible.map(libraryItemToOldJSONExpanded) }
}
