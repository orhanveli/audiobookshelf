import { and, eq, inArray } from 'drizzle-orm'
import { checkCanAccessLibraryItem, type AccessCheckedItem } from '../auth/item-access'
import type { Db } from '../db'
import { books, bookSeries, collectionBooks, libraryItems, podcasts, users, type FeedRow, type UserRow } from '../db/schema'
import { bookIncludedAudioFiles } from '../serializers/book'

const access = ({ libraryId, explicit, tags }: { libraryId: string | null; explicit: boolean | null; tags: string[] | null }): AccessCheckedItem => ({ libraryId, media: { explicit: !!explicit, tags } })

/**
 * Who may learn of a feed: a user who may open every item in it. `GET /feed/:slug` is public, so the address alone gives away the
 * audio. A collection or series feed holds the books with audio that its owner may open (P2-R41), none when the owner is gone.
 * Callers check access to the collection or series itself. Legacy checks only that, for events and `include=rssfeed` alike.
 */
export async function feedAccess(db: Db, feedRows: FeedRow[]): Promise<(feed: FeedRow, user: UserRow) => boolean> {
  const idsOf = (type: string) => feedRows.flatMap((feed) => (feed.entityType === type && feed.entityId ? [feed.entityId] : []))
  const itemIds = idsOf('libraryItem')
  const collectionIds = idsOf('collection')
  const seriesIds = idsOf('series')
  const ownerIds = feedRows.flatMap((feed) => feed.userId ?? [])

  const items = itemIds.length
    ? await db
        .select({ id: libraryItems.id, mediaType: libraryItems.mediaType, libraryId: libraryItems.libraryId, book: { explicit: books.explicit, tags: books.tags }, podcast: { explicit: podcasts.explicit, tags: podcasts.tags } })
        .from(libraryItems)
        .leftJoin(books, eq(books.id, libraryItems.mediaId))
        .leftJoin(podcasts, eq(podcasts.id, libraryItems.mediaId))
        .where(inArray(libraryItems.id, itemIds))
    : []
  const book = { libraryId: libraryItems.libraryId, explicit: books.explicit, tags: books.tags, audioFiles: books.audioFiles }
  const itemOfBook = and(eq(libraryItems.mediaId, books.id), eq(libraryItems.mediaType, 'book'))
  const entityBooks = [
    ...(collectionIds.length ? await db.select({ entityId: collectionBooks.collectionId, ...book }).from(collectionBooks).innerJoin(books, eq(books.id, collectionBooks.bookId)).innerJoin(libraryItems, itemOfBook).where(inArray(collectionBooks.collectionId, collectionIds)) : []),
    ...(seriesIds.length ? await db.select({ entityId: bookSeries.seriesId, ...book }).from(bookSeries).innerJoin(books, eq(books.id, bookSeries.bookId)).innerJoin(libraryItems, itemOfBook).where(inArray(bookSeries.seriesId, seriesIds)) : [])
  ].filter((row) => bookIncludedAudioFiles(row).length)
  const owners = entityBooks.length && ownerIds.length ? await db.select().from(users).where(inArray(users.id, ownerIds)) : []

  return (feed, user) => {
    if (feed.entityType === 'libraryItem') {
      const item = items.find((row) => row.id === feed.entityId)
      const media = item?.mediaType === 'podcast' ? item.podcast : item?.book
      return !!item && !!media && checkCanAccessLibraryItem(user, access({ libraryId: item.libraryId, ...media }))
    }
    if (feed.entityType !== 'collection' && feed.entityType !== 'series') return false
    const owner = owners.find((row) => row.id === feed.userId)
    if (!owner) return true
    return entityBooks.every((row) => row.entityId !== feed.entityId || !checkCanAccessLibraryItem(owner, access(row)) || checkCanAccessLibraryItem(user, access(row)))
  }
}
