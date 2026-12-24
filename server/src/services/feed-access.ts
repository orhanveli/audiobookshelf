import { and, eq, inArray, sql } from 'drizzle-orm'
import { canAccessExplicitContent, checkCanAccessLibraryItem, type AccessCheckedItem } from '../auth/item-access'
import type { Db } from '../db'
import { books, bookSeries, collectionBooks, feedEpisodes, libraryItems, podcasts, type FeedRow, type UserRow } from '../db/schema'
import { bookIncludedAudioFiles } from '../serializers/book'

const access = ({ libraryId, explicit, tags }: { libraryId: string | null; explicit: boolean | null; tags: string[] | null }): AccessCheckedItem => ({ libraryId, media: { explicit: !!explicit, tags } })

/** The path and every folder above it. */
function pathAndFolders(path: string): string[] {
  const out = [path]
  for (let end = path.lastIndexOf('/'); end > 0; end = path.lastIndexOf('/', end - 1)) out.push(path.slice(0, end))
  return out
}

/**
 * Who may learn of a feed: a user who may open every item in it. `GET /feed/:slug` is public, so the address alone gives away the
 * audio. For a collection or series feed two sets of books count:
 * - every book with audio in it now, also one the owner may not open (P2-R41): the next `GET /feed/:slug` may publish it;
 * - every book the stored feed was built from, found by its episodes' files: until the next rebuild the row keeps those books' authors
 *   and cover, also when a book has left the collection or series or has no audio any more. A file that belongs to no book now (moved
 *   or deleted) is hidden from users with tag or explicit-content limits, since nothing tells what it was.
 * Callers check access to the collection or series itself. Legacy checks only that, for events and `include=rssfeed` alike.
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
  const book = { libraryId: libraryItems.libraryId, explicit: books.explicit, tags: books.tags }
  const itemOfBook = and(eq(libraryItems.mediaId, books.id), eq(libraryItems.mediaType, 'book'))
  const entityBooks = [
    ...(collectionIds.length ? await db.select({ entityId: collectionBooks.collectionId, audioFiles: books.audioFiles, ...book }).from(collectionBooks).innerJoin(books, eq(books.id, collectionBooks.bookId)).innerJoin(libraryItems, itemOfBook).where(inArray(collectionBooks.collectionId, collectionIds)) : []),
    ...(seriesIds.length ? await db.select({ entityId: bookSeries.seriesId, audioFiles: books.audioFiles, ...book }).from(bookSeries).innerJoin(books, eq(books.id, bookSeries.bookId)).innerJoin(libraryItems, itemOfBook).where(inArray(bookSeries.seriesId, seriesIds)) : [])
  ].filter((row) => bookIncludedAudioFiles(row).length)

  const feedIds = feedRows.filter((feed) => feed.entityType === 'collection' || feed.entityType === 'series').map((feed) => feed.id)
  const files = feedIds.length ? await db.selectDistinct({ feedId: feedEpisodes.feedId, filePath: feedEpisodes.filePath }).from(feedEpisodes).where(inArray(feedEpisodes.feedId, feedIds)) : []
  const candidates = [...new Set(files.flatMap(({ filePath }) => pathAndFolders(filePath ?? '')))]
  // One parameter for all paths: a feed can have more files than SQLite takes parameters.
  const holders = candidates.length
    ? await db
        .select({ path: libraryItems.path, ...book })
        .from(libraryItems)
        .innerJoin(books, itemOfBook)
        .where(sql`${libraryItems.path} IN (SELECT value FROM json_each(${JSON.stringify(candidates)}))`)
    : []
  const holdersByPath = Map.groupBy(holders, (row) => row.path!)
  const storedBooks = new Map<string, Set<(typeof holders)[number]>>()
  const withUnknownFile = new Set<string>()
  for (const { feedId, filePath } of files) {
    const found = pathAndFolders(filePath ?? '').flatMap((path) => holdersByPath.get(path) ?? [])
    if (!found.length) withUnknownFile.add(feedId!)
    const stored = storedBooks.get(feedId!) ?? storedBooks.set(feedId!, new Set()).get(feedId!)!
    for (const row of found) stored.add(row)
  }

  return (feed, user) => {
    if (feed.entityType === 'libraryItem') {
      const item = items.find((row) => row.id === feed.entityId)
      const media = item?.mediaType === 'podcast' ? item.podcast : item?.book
      return !!item && !!media && checkCanAccessLibraryItem(user, access({ libraryId: item.libraryId, ...media }))
    }
    if (feed.entityType !== 'collection' && feed.entityType !== 'series') return false
    if (withUnknownFile.has(feed.id) && !(user.permissions?.accessAllTags && canAccessExplicitContent(user))) return false
    return [...entityBooks.filter((row) => row.entityId === feed.entityId), ...(storedBooks.get(feed.id) ?? [])].every((row) => checkCanAccessLibraryItem(user, access(row)))
  }
}
