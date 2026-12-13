// Legacy `utils/queries/libraryItemsPodcastFilters.js` (`getFilteredLibraryItems`; the episode query is A1.3's).
import { and, countDistinct, eq, gt, gte, inArray, isNull, or, sql, type SQL } from 'drizzle-orm'
import type { Db } from '../../db'
import { feeds, libraryItems, mediaProgresses, podcastEpisodes, podcasts, type UserRow } from '../../db/schema'
import { libraryItemToOldJSONExpanded } from '../../serializers/library-item'
import { podcastEpisodeToOldJSON, podcastEpisodeToOldJSONExpanded, podcastToOldJSON } from '../../serializers/podcast'
import { logger } from '../../lib/logger'
import { loadMedia } from '../library-items'
import { userPermissionPodcastWhere } from '../permission-filters'
import { NO_LIMIT, assembleItems, chunks, loadFirstFeeds, type FilteredLibraryItem, type TextSearch } from './library-item-filters'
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
  const where = and(...group.where, userPermissionPodcastWhere(user))
  // One row per item: the page is cut in SQL like legacy's `findAll`, the total is a separate count.
  const paged = db
    .select({ id: libraryItems.id })
    .from(podcasts)
    .innerJoin(libraryItems, itemJoin)
    .where(where)
    .orderBy(...podcastOrder(sortBy, sortDesc, settings))
    .$dynamic()
  const page = (await (limit || offset ? paged.limit(limit || NO_LIMIT).offset(offset ?? 0) : paged)).map((r) => r.id)
  const [counted] = await db.select({ n: countDistinct(libraryItems.id) }).from(podcasts).innerJoin(libraryItems, itemJoin).where(where)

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
  return { libraryItems: items, count: counted?.n ?? 0 }
}

/** Legacy `getPodcastLibraryStats`. */
export async function getPodcastLibraryStats(db: Db, libraryId: string): Promise<{ totalDuration: number; numAudioFiles: number; totalItems: number; totalSize: number }> {
  const [size] = await db.all<{ totalSize: number | null }>(sql`SELECT SUM(li.size) AS totalSize FROM libraryItems li WHERE li.mediaType = "podcast" AND li.libraryId = ${libraryId};`)
  const [stat] = await db.all<{ totalDuration: number | null; totalItems: number | null; numAudioFiles: number | null }>(
    sql`SELECT SUM(json_extract(pe.audioFile, '$.duration')) AS totalDuration, COUNT(DISTINCT(li.id)) AS totalItems, COUNT(pe.id) AS numAudioFiles FROM libraryItems li, podcasts p LEFT OUTER JOIN podcastEpisodes pe ON pe.podcastId = p.id WHERE p.id = li.mediaId AND li.libraryId = ${libraryId};`
  )
  return { totalDuration: stat?.totalDuration || 0, numAudioFiles: stat?.numAudioFiles || 0, totalItems: stat?.totalItems || 0, totalSize: size?.totalSize || 0 }
}

/** Legacy `getGenresWithCount` (podcasts). */
export async function getPodcastGenresWithCount(db: Db, libraryId: string): Promise<Array<{ genre: string; count: number }>> {
  const rows = await db.all<{ value: string; numItems: number }>(sql`SELECT value, count(*) AS numItems FROM podcasts p, libraryItems li, json_each(p.genres) WHERE json_valid(p.genres) AND p.id = li.mediaId AND li.libraryId = ${libraryId} GROUP BY value ORDER BY numItems DESC;`)
  return rows.map((row) => ({ genre: row.value, count: row.numItems }))
}

/** Legacy `getLongestPodcasts` (limited to podcasts `user` may see, fixed legacy leak P2-R21): `duration` is the sum of the episodes' audio durations (null for none). */
export async function getLongestPodcasts(db: Db, libraryId: string, limit: number, user: UserRow): Promise<Array<{ id: string; title: string | null; duration: number | null }>> {
  return db
    .select({ id: libraryItems.id, title: podcasts.title, duration: sql<number | null>`(SELECT SUM(json_extract(pe.audioFile, '$.duration')) FROM podcastEpisodes pe WHERE pe.podcastId = ${podcasts.id})`.as('duration') })
    .from(podcasts)
    .innerJoin(libraryItems, and(eq(libraryItems.mediaId, podcasts.id), eq(libraryItems.libraryId, libraryId), eq(libraryItems.mediaType, 'podcast')))
    .where(userPermissionPodcastWhere(user))
    .orderBy(sql`duration DESC`)
    .limit(limit)
}

/** Legacy `libraryItemsPodcastFilters.search`: podcasts (title, author, iTunes ids), their episodes (title), tags and genres matching `query`. */
export async function searchPodcasts(db: Db, library: { id: string }, user: UserRow, query: string, limit: number, offset: number, text: TextSearch) {
  const like = `%${query}%`
  const permission = userPermissionPodcastWhere(user)
  const ids = await db
    .select({ id: libraryItems.id })
    .from(podcasts)
    .innerJoin(libraryItems, and(eq(podcasts.id, libraryItems.mediaId), eq(libraryItems.libraryId, library.id), eq(libraryItems.mediaType, 'podcast')))
    .where(and(or(text.match(podcasts.title), text.match(podcasts.author), sql`${podcasts.itunesId} LIKE ${like}`, sql`${podcasts.itunesArtistId} LIKE ${like}`), permission))
    .orderBy(sql`${podcasts}.rowid`)
    .limit(limit)
    .offset(offset)
  // Legacy hangs the bare podcast on the item: no episodes.
  const items = (await assembleItems(db, [...new Set(ids.map((r) => r.id))], () => ({}))).map((item) => ({ ...item, media: { ...item.media, podcastEpisodes: [] } }))

  const episodes = await db
    .select({ episode: podcastEpisodes, item: libraryItems })
    .from(podcastEpisodes)
    .innerJoin(podcasts, and(eq(podcasts.id, podcastEpisodes.podcastId), permission))
    .innerJoin(libraryItems, and(eq(libraryItems.mediaId, podcasts.id), eq(libraryItems.mediaType, 'podcast')))
    .where(and(text.match(podcastEpisodes.title), eq(libraryItems.libraryId, library.id)))
    .orderBy(sql`${podcastEpisodes}.rowid`)
    .limit(limit)
    .offset(offset)
  const episodeMedia = await loadMedia(db, episodes.map((e) => e.item))
  const episodeMatches = episodes.flatMap(({ episode, item }) => {
    const podcast = episodeMedia.get(item.id)?.media
    if (!podcast) return []
    const json: Record<string, unknown> = libraryItemToOldJSONExpanded({ ...item, media: { ...podcast, podcastEpisodes: [] } })
    json.recentEpisode = podcastEpisodeToOldJSONExpanded(episode, item.id)
    return [{ libraryItem: json }]
  })

  const matchValue = text.match(sql`json_each.value`)
  // Fixed legacy leak (P2-R21): facets only count podcasts the user may see.
  const permitted = permission ? sql` AND p.id IN (SELECT id FROM podcasts WHERE ${permission})` : sql``
  const tags = await db.all<{ value: string; numItems: number }>(sql`SELECT value, count(*) AS numItems FROM podcasts p, libraryItems li, json_each(p.tags) WHERE json_valid(p.tags) AND ${matchValue} AND p.id = li.mediaId AND li.libraryId = ${library.id}${permitted} GROUP BY value ORDER BY numItems DESC LIMIT ${limit} OFFSET ${offset};`)
  const genres = await db.all<{ value: string; numItems: number }>(sql`SELECT value, count(*) AS numItems FROM podcasts p, libraryItems li, json_each(p.genres) WHERE json_valid(p.genres) AND ${matchValue} AND p.id = li.mediaId AND li.libraryId = ${library.id}${permitted} GROUP BY value ORDER BY numItems DESC LIMIT ${limit} OFFSET ${offset};`)
  return {
    podcast: items.map((libraryItem) => ({ libraryItem: libraryItemToOldJSONExpanded(libraryItem) })),
    tags: tags.map((row) => ({ name: row.value, numItems: row.numItems })),
    genres: genres.map((row) => ({ name: row.value, numItems: row.numItems })),
    episodes: episodeMatches
  }
}

/** An episode shelf entry: the podcast's item (no episodes loaded, as legacy) and the episode as `recentEpisode` (legacy `toOldJSON`). */
export type EpisodeItem = FilteredLibraryItem & { recentEpisode: ReturnType<typeof podcastEpisodeToOldJSON> }

/**
 * Legacy `getFilteredPodcastEpisodes`: episodes for the home shelves. `progress` joins the user's own rows (an inner join, so an episode
 * without progress is out); `in-progress` / `finished` filter them, `recent` is the last 60 days. `count` is the total before paging.
 */
export async function getFilteredPodcastEpisodes(
  db: Db,
  libraryId: string,
  user: UserRow,
  filterGroup: string | null,
  filterValue: string | null,
  sortBy: string,
  sortDesc: boolean,
  limit: number,
  offset: number,
  isHomePage = false
): Promise<{ libraryItems: EpisodeItem[]; count: number }> {
  if (sortBy === 'progress' && filterGroup !== 'progress') {
    logger.warn('Cannot sort podcast episodes by progress without filtering by progress')
    sortBy = 'createdAt'
  }
  const dir = sql.raw(sortDesc ? 'DESC' : 'ASC')
  const withProgress = filterGroup === 'progress'
  const where: Array<SQL | undefined> = [eq(libraryItems.libraryId, libraryId), userPermissionPodcastWhere(user)]
  if (withProgress) {
    if (filterValue === 'in-progress') where.push(eq(mediaProgresses.isFinished, false), gt(mediaProgresses.currentTime, 0))
    else if (filterValue === 'finished') where.push(eq(mediaProgresses.isFinished, true))
  } else if (filterGroup === 'recent') {
    where.push(gte(podcastEpisodes.createdAt, new Date(Date.now() - 60 * DAY_MS)))
  }
  const order = sortBy === 'createdAt' ? [sql`${podcastEpisodes.createdAt} ${dir}`] : sortBy === 'progress' ? [sql`${mediaProgresses.updatedAt} ${dir}`] : []
  const progressOn = and(eq(mediaProgresses.mediaItemId, podcastEpisodes.id), eq(mediaProgresses.userId, user.id), withProgress && isHomePage ? eq(mediaProgresses.hideFromContinueListening, false) : undefined)
  const select = () => {
    const q = db.select({ episode: podcastEpisodes, item: libraryItems }).from(podcastEpisodes).innerJoin(podcasts, eq(podcasts.id, podcastEpisodes.podcastId)).innerJoin(libraryItems, and(eq(libraryItems.mediaId, podcasts.id), eq(libraryItems.mediaType, 'podcast'))).$dynamic()
    return withProgress ? q.innerJoin(mediaProgresses, progressOn) : q
  }
  const rows = await select()
    .where(and(...where))
    .orderBy(...order, sql`${podcastEpisodes}.rowid ${dir}`)
    .limit(limit)
    .offset(offset)
  const countQuery = db.select({ n: sql<number>`count(distinct ${podcastEpisodes.id})` }).from(podcastEpisodes).innerJoin(podcasts, eq(podcasts.id, podcastEpisodes.podcastId)).innerJoin(libraryItems, and(eq(libraryItems.mediaId, podcasts.id), eq(libraryItems.mediaType, 'podcast'))).$dynamic()
  const [counted] = await (withProgress ? countQuery.innerJoin(mediaProgresses, progressOn) : countQuery).where(and(...where))
  const media = await loadMedia(db, rows.map((r) => r.item))
  const entries = rows.flatMap(({ episode, item }) => {
    const podcast = media.get(item.id)?.media
    return podcast ? [{ ...item, media: { ...podcast, podcastEpisodes: [] }, recentEpisode: podcastEpisodeToOldJSON(episode, item.id) } as EpisodeItem] : []
  })
  return { libraryItems: entries, count: counted?.n ?? 0 }
}

/** Legacy `getRecentEpisodes`: the library's unfinished episodes (for this user), newest published first, each with its podcast. */
export async function getRecentEpisodes(db: Db, user: UserRow, library: { id: string }, limit: number, offset: number) {
  const base = () =>
    db
      .select({ episode: podcastEpisodes, podcast: podcasts, item: libraryItems })
      .from(podcastEpisodes)
      .innerJoin(podcasts, and(eq(podcasts.id, podcastEpisodes.podcastId), userPermissionPodcastWhere(user)))
      .innerJoin(libraryItems, and(eq(libraryItems.mediaId, podcasts.id), eq(libraryItems.mediaType, 'podcast'), eq(libraryItems.libraryId, library.id)))
      .leftJoin(mediaProgresses, and(eq(mediaProgresses.mediaItemId, podcastEpisodes.id), eq(mediaProgresses.userId, user.id)))
      .where(or(isNull(mediaProgresses.isFinished), eq(mediaProgresses.isFinished, false)))
  const rows = await base()
    .orderBy(sql`${podcastEpisodes.publishedAt} DESC`, sql`${podcastEpisodes}.rowid DESC`)
    .limit(limit)
    .offset(offset)
  return rows.map(({ episode, podcast, item }) => ({
    ...podcastEpisodeToOldJSONExpanded(episode, item.id),
    podcast: podcastToOldJSON({ ...podcast, podcastEpisodes: [] }, item.id),
    libraryId: item.libraryId
  }))
}
