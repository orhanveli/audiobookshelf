import { and, eq, inArray } from 'drizzle-orm'
import { checkCanAccessLibraryItem, type AccessCheckedItem } from '../auth/item-access'
import type { Db } from '../db'
import { books, bookSeries, collectionBooks, libraryItems, podcasts, type FeedRow, type UserRow } from '../db/schema'
import { bookIncludedAudioFiles } from '../serializers/book'

const access = ({ libraryId, explicit, tags }: { libraryId: string | null; explicit: boolean | null; tags: string[] | null }): AccessCheckedItem => ({ libraryId, media: { explicit: !!explicit, tags } })

/**
 * Who may learn of a feed: a user who may open every item in it. `GET /feed/:slug` is public, so the address alone gives away the
 * audio. For a collection or series feed every book with audio counts, also one the owner may not open (P2-R41): the stored row keeps
 * the authors and cover of the books it was built from until the next rebuild, whatever the owner may open now. Callers check
 * access to the collection or series itself. Legacy checks only that, for events and `include=rssfeed` alike.
 */
export async function feedAccess(db: Db, feedRows: FeedRow[]): Promise<(feed: FeedRow, user: UserRow) => boolean> {
  const idsOf = (type: string) => feedRows.flatMap((feed) => (feed.entityType === type && feed.entityId ? [feed.entityId] : []))
  const itemIds = idsOf('libraryItem')
  const collectionIds = idsOf('collection')
  const seriesIds = idsOf('series')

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

  return (feed, user) => {
    if (feed.entityType === 'libraryItem') {
      const item = items.find((row) => row.id === feed.entityId)
      const media = item?.mediaType === 'podcast' ? item.podcast : item?.book
      return !!item && !!media && checkCanAccessLibraryItem(user, access({ libraryId: item.libraryId, ...media }))
    }
    if (feed.entityType !== 'collection' && feed.entityType !== 'series') return false
    return entityBooks.every((row) => row.entityId !== feed.entityId || checkCanAccessLibraryItem(user, access(row)))
  }
}
