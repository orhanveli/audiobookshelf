import { and, eq, inArray, sql } from 'drizzle-orm'
import { isAdminOrUp } from '../../auth/item-access'
import type { Db } from '../../db'
import { books, libraryItems, mediaProgresses, series, type UserRow } from '../../db/schema'
import { logger } from '../../lib/logger'
import { naturalAsc } from '../../lib/natural-sort'
import { feedToOldJSONMinified } from '../../serializers/feed'
import { seriesToOldJSON } from '../../serializers/series'
import type { FeedCore } from '../feed-core'
import type { LibraryWithFolders } from '../libraries'
import { userPermissionBookWhere } from '../permission-filters'
import type { SettingsService } from '../settings'
import { getLibraryAuthors } from '../queries/author-filters'
import { getLibraryItemsForSeries } from '../queries/library-items-book-filters'
import { getRecentEpisodes } from '../queries/library-items-podcast-filters'
import { getFilteredSeries } from '../queries/series-filters'

/** The browse endpoints of a library: series, authors, narrators and recent episodes (legacy `LibraryController` handlers on `seriesFilters` etc.). */
export class LibraryBrowseService {
  private readonly db: Db
  private readonly settings: SettingsService
  private readonly feeds: Pick<FeedCore, 'findFeedForEntityId'>

  constructor({ db, settings, feeds }: { db: Db; settings: SettingsService; feeds: Pick<FeedCore, 'findFeedForEntityId'> }) {
    this.db = db
    this.settings = settings
    this.feeds = feeds
  }

  /** Legacy `getAllSeriesForLibrary`'s query. */
  getSeries(library: LibraryWithFolders, user: UserRow, o: { filterBy?: string; sortBy?: string; sortDesc: boolean; include: string[]; limit: number; offset: number }) {
    return getFilteredSeries(this.db, library, user, o.filterBy, o.sortBy, o.sortDesc, o.include, o.limit, o.offset, { sortingIgnorePrefix: this.settings.serverSettings.sortingIgnorePrefix })
  }

  /** Legacy `getSeriesForLibrary`; null is the 404 (unknown, another library's, or no book the user may see). */
  async getSeriesById(library: LibraryWithFolders, user: UserRow, seriesId: string, include: string[]): Promise<Record<string, unknown> | null> {
    const found = (await this.db.select().from(series).where(eq(series.id, seriesId)).limit(1))[0]
    if (!found || found.libraryId !== library.id) return null
    const items = await getLibraryItemsForSeries(this.db, found, user)
    if (!items.length) {
      logger.warn(`[LibraryController] User "${user.username}" attempted to access series "${found.id}" with no accessible books`)
      return null
    }
    const json: Record<string, unknown> = seriesToOldJSON(found)
    if (include.includes('progress')) {
      const finishedBooks = new Set(
        (await this.db.select({ id: mediaProgresses.mediaItemId }).from(mediaProgresses).where(and(eq(mediaProgresses.userId, user.id), eq(mediaProgresses.isFinished, true), inArray(mediaProgresses.mediaItemId, items.map((li) => li.mediaId!))))).map((r) => r.id)
      )
      const finished = items.filter((li) => finishedBooks.has(li.mediaId!))
      json.progress = { libraryItemIds: items.map((li) => li.id), libraryItemIdsFinished: finished.map((li) => li.id), isFinished: finished.length >= items.length }
    }
    if (include.includes('rssfeed')) {
      const feed = await this.feeds.findFeedForEntityId(found.id)
      json.rssFeed = feed ? feedToOldJSONMinified(feed) : null
    }
    return json
  }

  /** Legacy `getAuthors`: `paging` null is the unpaginated answer. */
  async getAuthors(library: LibraryWithFolders, user: UserRow, o: { sortBy?: string; sortDesc: boolean; paging: { limit: number; page: number } | null }) {
    const dir = sql.raw(o.sortDesc ? 'DESC' : 'ASC')
    let order
    const paging = o.paging
    if (o.sortBy === 'name') order = sql`name COLLATE NOCASE ${dir}`
    else if (o.sortBy === 'lastFirst') order = sql`lastFirst COLLATE NOCASE ${dir}`
    else if (o.sortBy === 'addedAt') order = sql`createdAt ${dir}`
    else if (o.sortBy === 'updatedAt') order = sql`updatedAt ${dir}`
    const sqlPaging = o.sortBy === 'numBooks' ? null : paging
    const includeEmpty = isAdminOrUp(user)
    const found = await getLibraryAuthors(this.db, library.id, userPermissionBookWhere(user), includeEmpty, order, sqlPaging?.limit, sqlPaging ? sqlPaging.page * sqlPaging.limit : undefined)
    let result = found.authors
    // The numBooks sort is done after the query, on everything.
    if (o.sortBy === 'numBooks') {
      result = [...result].sort((a, b) => (o.sortDesc ? b.numBooks - a.numBooks : a.numBooks - b.numBooks))
      if (paging) result = result.slice(paging.page * paging.limit, paging.page * paging.limit + paging.limit)
    }
    return { authors: result, count: found.count }
  }

  /**
   * Legacy `getNarrators`: every narrator of the library's books with the number of books, in natural order. Only books the user may see
   * count (legacy lists them all: P2-R25, a blocked book's narrator is not shown).
   */
  async getNarrators(library: LibraryWithFolders, user: UserRow) {
    const rows = await this.db
      .select({ title: books.title, narrators: books.narrators })
      .from(books)
      .innerJoin(libraryItems, and(eq(libraryItems.mediaId, books.id), eq(libraryItems.libraryId, library.id), eq(libraryItems.mediaType, 'book')))
      .where(and(sql`json_array_length(${books.narrators}) > 0`, userPermissionBookWhere(user)))
      .orderBy(sql`${books}.rowid`)
    const narrators: Record<string, { id: string; name: string; numBooks: number }> = {}
    for (const book of rows) {
      for (const n of book.narrators as unknown[]) {
        if (typeof n !== 'string') {
          logger.error(`[LibraryController] getNarrators: Invalid narrator "${n}" on book "${book.title}"`)
        } else if (!narrators[n]) {
          narrators[n] = { id: encodeURIComponent(Buffer.from(n).toString('base64')), name: n, numBooks: 1 }
        } else {
          narrators[n].numBooks++
        }
      }
    }
    return naturalAsc(Object.values(narrators), (n) => n.name)
  }

  /** Legacy `getRecentEpisodes`. */
  getRecentEpisodes(library: LibraryWithFolders, user: UserRow, limit: number, offset: number) {
    return getRecentEpisodes(this.db, user, library, limit, offset)
  }
}
