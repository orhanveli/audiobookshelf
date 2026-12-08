// Legacy `utils/queries/libraryItemsPodcastFilters.js` (`getFilteredLibraryItems`; the episode query is A1.3's).
import { and, eq, gte, inArray, or, sql, type SQL } from 'drizzle-orm'
import type { Db } from '../../db'
import { feeds, libraryItems, mediaProgresses, podcasts, type UserRow } from '../../db/schema'
import { userPermissionPodcastWhere } from '../permission-filters'
import { assembleItems, chunks, loadFirstFeeds, type FilteredLibraryItem } from './library-item-filters'
import type { FilterSettings } from './library-items-book-filters'

const DAY_MS = 24 * 60 * 60 * 1000
const rowid = (table: object) => sql`${table}.rowid`

/** Legacy `getMediaGroupQuery` and the item-side groups: the podcast library knows only these; any other group selects everything. */
function podcastGroup(group: string | null, value: string | null): { itemWhere: SQL[]; where: SQL[] } {
  const result = { itemWhere: [] as SQL[], where: [] as SQL[] }
  if (group === 'genres' || group === 'tags') {
    const column = podcasts[group]
    result.where.push(sql`(SELECT count(*) FROM json_each(${column}) WHERE json_valid(${column}) AND json_each.value = ${value}) >= 1`)
  } else if (group === 'languages') {
    result.where.push(value === null ? sql`${podcasts.language} IS NULL` : eq(podcasts.language, value))
  } else if (group === 'explicit') {
    result.where.push(eq(podcasts.explicit, true))
  } else if (group === 'feed-open') {
    result.where.push(sql`EXISTS (SELECT 1 FROM ${feeds} WHERE ${feeds.entityId} = ${libraryItems.id} AND ${feeds.entityType} = 'libraryItem')`)
  } else if (group === 'issues') {
    result.itemWhere.push(or(eq(libraryItems.isMissing, true), eq(libraryItems.isInvalid, true))!)
  } else if (group === 'recent') {
    result.itemWhere.push(gte(libraryItems.createdAt, new Date(Date.now() - 60 * DAY_MS)))
  }
  return result
}

/** Legacy `getOrder`; ties are pinned to `libraryItems` row order like the book query (`bookOrder`). */
function podcastOrder(sortBy: string | null, sortDesc: boolean, settings: FilterSettings): SQL[] {
  const dir = sql.raw(sortDesc ? 'desc' : 'asc')
  const indexed = ['addedAt', 'size', 'media.metadata.title'].includes(sortBy ?? '')
  const tie = sql`${rowid(libraryItems)} ${sql.raw(indexed && sortDesc ? 'desc' : 'asc')}`
  switch (sortBy) {
    case 'addedAt':
      return [sql`${libraryItems.createdAt} ${dir}`, tie]
    case 'size':
      return [sql`${libraryItems.size} ${dir}`, tie]
    case 'birthtimeMs':
      return [sql`${libraryItems.birthtime} ${dir}`, tie]
    case 'mtimeMs':
      return [sql`${libraryItems.mtime} ${dir}`, tie]
    case 'media.metadata.author':
      return [sql`${podcasts.author} COLLATE NOCASE ${sql.raw(sortDesc ? 'DESC NULLS FIRST' : 'ASC NULLS LAST')}`, tie]
    case 'media.metadata.title':
      return [settings.sortingIgnorePrefix ? sql`${libraryItems.titleIgnorePrefix} COLLATE NOCASE ${dir}` : sql`${libraryItems.title} COLLATE NOCASE ${dir}`, tie]
    case 'media.numTracks':
      return [sql`${podcasts.numEpisodes} ${dir}`, tie]
    case 'random':
      return [sql`RANDOM()`]
    default:
      return [tie]
  }
}

/** Legacy `libraryItemsPodcastFilters.getFilteredLibraryItems`: same contract as the book query (`count` before paging). */
export async function getFilteredPodcastLibraryItems(
  db: Db,
  libraryId: string,
  user: UserRow,
  filterGroup: string | null,
  filterValue: string | null,
  sortBy: string | null,
  sortDesc: boolean,
  include: string[],
  limit: number | null,
  offset: number | null,
  settings: FilterSettings = { sortingIgnorePrefix: false }
): Promise<{ libraryItems: FilteredLibraryItem[]; count: number }> {
  const group = podcastGroup(filterGroup, filterValue)
  const itemJoin = and(eq(podcasts.id, libraryItems.mediaId), eq(libraryItems.libraryId, libraryId), eq(libraryItems.mediaType, 'podcast'), ...group.itemWhere)
  const rows = await db
    .select({ id: libraryItems.id })
    .from(podcasts)
    .innerJoin(libraryItems, itemJoin)
    .where(and(...group.where, userPermissionPodcastWhere(user)))
    .orderBy(...podcastOrder(sortBy, sortDesc, settings))
  const ids = [...new Set(rows.map((r) => r.id))]
  const start = offset ?? 0
  const page = ids.slice(start, limit ? start + limit : undefined)

  const feedsByItem = filterGroup === 'feed-open' || include.includes('rssfeed') ? await loadFirstFeeds(db, page) : new Map()
  const items = await assembleItems(db, page, (item) => (feedsByItem.has(item.id) ? { rssFeed: feedsByItem.get(item.id)! } : {}))
  if (include.includes('numepisodesincomplete')) {
    // Legacy counts the user's finished progress rows per podcast.
    const finished = new Map<string, number>()
    for (const part of chunks(items.map((i) => i.mediaId!))) {
      const done = await db
        .select({ podcastId: mediaProgresses.podcastId, n: sql<number>`count(*)` })
        .from(mediaProgresses)
        .where(and(eq(mediaProgresses.userId, user.id), eq(mediaProgresses.isFinished, true), inArray(mediaProgresses.podcastId, part)))
        .groupBy(mediaProgresses.podcastId)
      for (const row of done) finished.set(row.podcastId!, row.n)
    }
    for (const item of items) item.numEpisodesIncomplete = ((item.media as { numEpisodes: number | null }).numEpisodes ?? 0) - (finished.get(item.mediaId!) ?? 0)
  }
  return { libraryItems: items, count: ids.length }
}
