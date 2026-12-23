import path from 'node:path'
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm'
import type { Db } from '../../db'
import { bookSeries, books, feedEpisodes, feeds, libraryItems, podcastEpisodes, series, users, type FeedEpisodeRow, type FeedRow, type SeriesRow } from '../../db/schema'
import { checkCanAccessLibraryItem } from '../../auth/item-access'
import { canAccessLibrary } from '../../auth/library-access'
import { logger } from '../../lib/logger'
import type { Plan3Ports } from '../../ports'
import { bookAuthorName, bookIncludedAudioFiles, bookTracklist } from '../../serializers/book'
import { feedToOldJSONMinified } from '../../serializers/feed'
import { feedAccess } from '../feed-access'
import type { FeedCore, FeedWithEpisodes } from '../feed-core'
import { isPodcastMedia, type BookExpanded, type LibraryItemExpanded, type LibraryItemService, type PodcastExpanded } from '../library-items'
import { sequenceNumber } from '../queries/library-item-filters'
import type { CollectionRow, CollectionService } from './collections'

/** A book item of a collection or series feed: the book is `item.media`. */
type BookItem = LibraryItemExpanded & { media: BookExpanded }

/** The entity of a collection or series feed with its book items the owner may open, and those it may not (`hidden`). */
type EntityBooks = ({ kind: 'collection'; row: CollectionRow } | { kind: 'series'; row: SeriesRow }) & { items: BookItem[]; hidden: BookItem[] }

export interface FeedOptions {
  serverAddress: string
  slug: string
  metadataDetails?: unknown
}

type FeedObj = Omit<FeedRow, 'id' | 'createdAt' | 'updatedAt' | 'preventIndexing' | 'ownerName' | 'ownerEmail'> & Partial<Pick<FeedRow, 'preventIndexing' | 'ownerName' | 'ownerEmail'>>
type FeedEpisodeObj = Omit<FeedEpisodeRow, 'createdAt' | 'updatedAt'>

/** The columns legacy's `bulkCreate(..., { updateOnDuplicate })` rewrites for an episode that already exists (not `updatedAt`). */
const UPSERT_COLUMNS = ['title', 'author', 'description', 'siteURL', 'enclosureURL', 'enclosureType', 'enclosureSize', 'pubDate', 'season', 'episode', 'episodeType', 'duration', 'filePath', 'explicit'] as const

const later = (a: Date, b: Date | null | undefined) => (b && b > a ? b : a)

/** Legacy `dateAndTime.format(date, 'ddd, DD MMM YYYY HH:mm:ss [GMT]')`: the server's local time, labelled GMT as legacy does. */
function formatPubDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][date.getDay()]
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][date.getMonth()]
  return `${day}, ${pad(date.getDate())} ${month} ${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())} GMT`
}

/** Legacy `Feed.getFeedImageURL`. */
function feedImageURL(slug: string, coverPath: string | null | undefined, entityUpdatedAt: Date | null | undefined): string {
  if (!coverPath) return '/Logo.png'
  return `/feed/${slug}/cover${path.extname(coverPath)}${entityUpdatedAt != null ? `?ts=${entityUpdatedAt.valueOf()}` : ''}`
}

/** Legacy `RssFeedManager.getFeedOptionsFromReqOptions`. */
function feedOptionsOf(options: FeedOptions): Pick<FeedRow, 'preventIndexing' | 'ownerName' | 'ownerEmail'> {
  const details = (options.metadataDetails || {}) as Record<string, unknown>
  const string = (v: unknown) => (v && typeof v === 'string' ? v : null)
  return { preventIndexing: details.preventIndexing !== false, ownerName: string(details.ownerName), ownerEmail: string(details.ownerEmail) }
}

/** Legacy `FeedEpisode.checkUseChapterTitlesForEpisodes`. */
function useChapterTitles(trackList: Array<{ startOffset: number }>, book: BookExpanded): boolean {
  const chapters = book.chapters || []
  if (trackList.length !== chapters.length) return false
  return trackList.every((track, i) => Math.abs(chapters[i]!.start - track.startOffset) < 1)
}

/** Legacy `FeedEpisode.getFeedEpisodeObjFromAudiobookTrack`. */
function episodeFromTrack(book: BookExpanded, pubDateStart: Date, feed: FeedObj & { id: string }, slug: string, track: ReturnType<typeof bookTracklist>[number], chapterTitles: boolean, offsetIndex: number, existingId?: string): FeedEpisodeObj {
  const id = existingId || crypto.randomUUID()
  const ext = path.extname(track.metadata.filename)
  let title = path.basename(track.metadata.filename, ext)
  if (bookIncludedAudioFiles(book).length == 1) {
    title = book.title!
  } else if (chapterTitles) {
    const matchingChapter = book.chapters!.find((ch) => Math.abs(ch.start - track.startOffset) < 1)
    if (matchingChapter?.title) title = matchingChapter.title
  }
  return {
    id,
    title,
    author: feed.author,
    description: book.description || '',
    siteURL: feed.siteURL,
    enclosureURL: `/feed/${slug}/item/${id}/media${ext}`,
    enclosureType: track.mimeType ?? null,
    enclosureSize: track.metadata.size,
    pubDate: formatPubDate(new Date(pubDateStart.valueOf() + offsetIndex * 60000)),
    season: null,
    episode: null,
    episodeType: null,
    duration: track.duration,
    filePath: track.metadata.path,
    explicit: book.explicit,
    feedId: feed.id
  }
}

/** Legacy `Feed.getFeedObjForCollection` / `getFeedObjForSeries` (what they share). */
function feedObjForBooks(entity: { id: string; updatedAt: Date }, bookItems: BookItem[], userId: string | null, slug: string, serverAddress: string) {
  const booksWithTracks = bookItems.filter((item) => bookIncludedAudioFiles(item.media).length)
  const entityUpdatedAt = booksWithTracks.reduce((mostRecent, item) => later(mostRecent, later(item.media.updatedAt, item.updatedAt)), entity.updatedAt)
  const firstBookWithCover = booksWithTracks.find((item) => item.media.coverPath)
  const allBookAuthorNames: string[] = []
  for (const item of booksWithTracks) for (const author of item.media.authors) if (!allBookAuthorNames.includes(author.name!)) allBookAuthorNames.push(author.name!)
  let author = allBookAuthorNames.slice(0, 3).join(', ')
  if (allBookAuthorNames.length > 3) author += ' & more'
  return {
    booksWithTracks,
    feedObj: {
      slug,
      entityId: entity.id,
      entityUpdatedAt,
      serverAddress,
      feedURL: `/feed/${slug}`,
      imageURL: feedImageURL(slug, firstBookWithCover?.media.coverPath, entityUpdatedAt),
      author,
      podcastType: 'serial',
      language: null,
      explicit: booksWithTracks.some((item) => item.media.explicit),
      coverPath: firstBookWithCover?.media.coverPath || null,
      userId
    }
  }
}

/** Legacy `RssFeedManager` (opening, updating, serving) and the `Feed` / `FeedEpisode` model methods behind it. */
export class FeedService {
  private readonly db: Db
  private readonly feedCore: FeedCore
  private readonly libraryItems: LibraryItemService
  private readonly collections: CollectionService
  private readonly realtime: Plan3Ports['realtime']

  constructor(deps: { db: Db; feeds: FeedCore; libraryItems: LibraryItemService; collections: CollectionService; ports: Pick<Plan3Ports, 'realtime'> }) {
    this.db = deps.db
    this.feedCore = deps.feeds
    this.libraryItems = deps.libraryItems
    this.collections = deps.collections
    this.realtime = deps.ports.realtime
  }

  /** Legacy `RssFeedManager.getFeeds`: every feed with its episodes. */
  async getFeeds(): Promise<FeedWithEpisodes[]> {
    const feedRows = await this.db.select().from(feeds).orderBy(asc(sql`${feeds}.rowid`))
    const episodeRows = await this.db.select().from(feedEpisodes).orderBy(asc(sql`${feedEpisodes}.rowid`))
    return feedRows.map((feed) => ({ ...feed, feedEpisodes: episodeRows.filter((ep) => ep.feedId === feed.id) }))
  }

  async findById(id: string): Promise<FeedRow | undefined> {
    return this.db.select().from(feeds).where(eq(feeds.id, id)).get()
  }

  /** Legacy `checkExistsBySlug`. */
  async checkExistsBySlug(slug: string): Promise<boolean> {
    return !!(await this.db.select({ id: feeds.id }).from(feeds).where(eq(feeds.slug, slug)).get())
  }

  /**
   * Legacy `Series.getExpandedById` (`models/Series.js:62`): the series with its books (library item, authors, series), ordered by
   * `CAST(bookSeries.sequence AS FLOAT) ASC NULLS LAST`; no user filter (a public feed has no user). A book without a library item is
   * left out (legacy reads `book.libraryItem` and throws).
   */
  async getSeriesExpandedById(seriesId: string): Promise<{ series: SeriesRow; items: BookItem[] } | null> {
    const row = await this.db.select().from(series).where(eq(series.id, seriesId)).get()
    if (!row) return null
    const links = await this.db
      .select({ itemId: libraryItems.id })
      .from(bookSeries)
      .innerJoin(libraryItems, eq(libraryItems.mediaId, bookSeries.bookId))
      .where(eq(bookSeries.seriesId, seriesId))
      .orderBy(sql`${sequenceNumber} ASC NULLS LAST`, asc(sql`${bookSeries}.rowid`))
    const loaded = await this.libraryItems.findAllExpandedWhere({ ids: links.map((l) => l.itemId) })
    const items = links.map((l) => loaded.find((item) => item.id === l.itemId)).filter((item): item is BookItem => !!item && !isPodcastMedia(item.media))
    return { series: row, items }
  }

  private feedObjForLibraryItem(userId: string | null, item: LibraryItemExpanded, slug: string, serverAddress: string): FeedObj {
    const media = item.media
    let entityUpdatedAt = item.updatedAt
    // Podcast feeds use the most recent episode updatedAt; book feeds use Book.updatedAt if more recent
    if (isPodcastMedia(media)) entityUpdatedAt = media.podcastEpisodes.reduce((mostRecent, episode) => later(mostRecent, episode.updatedAt), entityUpdatedAt)
    else entityUpdatedAt = later(entityUpdatedAt, media.updatedAt)
    return {
      slug,
      entityType: 'libraryItem',
      entityId: item.id,
      entityUpdatedAt,
      serverAddress,
      feedURL: `/feed/${slug}`,
      imageURL: feedImageURL(slug, media.coverPath, entityUpdatedAt),
      siteURL: `/item/${item.id}`,
      title: media.title,
      description: media.description,
      author: isPodcastMedia(media) ? media.author : bookAuthorName(media),
      podcastType: isPodcastMedia(media) ? media.podcastType : 'serial',
      language: media.language,
      explicit: media.explicit,
      coverPath: media.coverPath,
      userId
    }
  }

  private feedObjForCollection(userId: string | null, collection: { id: string; name: string | null; description: string | null; updatedAt: Date }, items: BookItem[], slug: string, serverAddress: string) {
    const { feedObj, booksWithTracks } = feedObjForBooks(collection, items, userId, slug, serverAddress)
    return { booksWithTracks, feedObj: { ...feedObj, entityType: 'collection', siteURL: `/collection/${collection.id}`, title: collection.name, description: collection.description || '' } as FeedObj }
  }

  private feedObjForSeries(userId: string | null, row: SeriesRow, items: BookItem[], slug: string, serverAddress: string) {
    const { feedObj, booksWithTracks } = feedObjForBooks(row, items, userId, slug, serverAddress)
    // Legacy reads `booksWithTracks[0].libraryItem`: a series without audio throws here (the caller's catch).
    const siteURL = `/library/${booksWithTracks[0]!.libraryId}/series/${row.id}`
    return { booksWithTracks, feedObj: { ...feedObj, entityType: 'series', siteURL, title: row.name, description: row.description || '' } as FeedObj }
  }

  /** Legacy `FeedEpisode.createFromPodcastEpisodes` (the objects; written by `writeEpisodes`). */
  private episodesFromPodcast(item: LibraryItemExpanded & { media: PodcastExpanded }, feed: FeedObj & { id: string }, slug: string, existing: FeedEpisodeRow[]): FeedEpisodeObj[] {
    const sign = feed.podcastType === 'episodic' ? -1 : 1
    const episodes = [...item.media.podcastEpisodes].sort((a, b) => sign * (new Date(a.pubDate!).valueOf() - new Date(b.pubDate!).valueOf()) || 0)
    return episodes.map((episode) => {
      const audioFile = episode.audioFile!
      const id = existing.find((fe) => fe.filePath === audioFile.metadata.path)?.id || crypto.randomUUID()
      return {
        id,
        title: episode.title,
        author: feed.author,
        description: episode.description,
        siteURL: feed.siteURL,
        enclosureURL: `/feed/${slug}/item/${id}/media${path.extname(audioFile.metadata.filename)}`,
        enclosureType: audioFile.mimeType ?? null,
        enclosureSize: audioFile.metadata.size,
        pubDate: episode.pubDate,
        season: episode.season,
        episode: episode.episode,
        episodeType: episode.episodeType,
        duration: audioFile.duration,
        filePath: audioFile.metadata.path,
        explicit: item.media.explicit,
        feedId: feed.id
      }
    })
  }

  /** Legacy `FeedEpisode.createFromAudiobookTracks`. */
  private episodesFromItemTracks(item: BookItem, feed: FeedObj & { id: string }, slug: string, existing: FeedEpisodeRow[]): FeedEpisodeObj[] {
    const trackList = bookTracklist(item.media, item.id)
    const chapterTitles = useChapterTitles(trackList, item.media)
    return trackList.map((track, i) => episodeFromTrack(item.media, item.createdAt, feed, slug, track, chapterTitles, i, existing.find((ep) => ep.filePath === track.metadata.path)?.id))
  }

  /** Legacy `FeedEpisode.createFromBooks`: pub dates from the earliest library item, one minute apart across every book's tracks. */
  private episodesFromBooks(bookItems: BookItem[], feed: FeedObj & { id: string }, slug: string, existing: FeedEpisodeRow[]): FeedEpisodeObj[] {
    const earliest = bookItems.length ? bookItems.reduce((first, item) => (item.createdAt < first.createdAt ? item : first)).createdAt : new Date(NaN)
    const episodes: FeedEpisodeObj[] = []
    for (const item of bookItems) {
      const trackList = bookTracklist(item.media, item.id)
      const chapterTitles = useChapterTitles(trackList, item.media)
      for (const track of trackList) episodes.push(episodeFromTrack(item.media, earliest, feed, slug, track, chapterTitles, episodes.length, existing.find((ep) => ep.filePath === track.metadata.path)?.id))
    }
    return episodes
  }

  private episodesFor(entity: { item: LibraryItemExpanded } | { books: BookItem[] }, feed: FeedObj & { id: string }, slug: string, existing: FeedEpisodeRow[]): FeedEpisodeObj[] {
    if ('books' in entity) return this.episodesFromBooks(entity.books, feed, slug, existing)
    const item = entity.item
    return isPodcastMedia(item.media) ? this.episodesFromPodcast(item as LibraryItemExpanded & { media: PodcastExpanded }, feed, slug, existing) : this.episodesFromItemTracks(item as BookItem, feed, slug, existing)
  }

  /** Legacy `bulkCreate(objs, { updateOnDuplicate })`: insert, or rewrite the listed columns of an episode that exists. */
  private writeEpisodes(tx: Parameters<Parameters<Db['transaction']>[0]>[0], episodes: FeedEpisodeObj[], now: Date): FeedEpisodeRow[] {
    if (!episodes.length) return []
    const rows = episodes.map((ep) => ({ ...ep, createdAt: now, updatedAt: now }))
    tx.insert(feedEpisodes)
      .values(rows)
      .onConflictDoUpdate({ target: feedEpisodes.id, set: Object.fromEntries(UPSERT_COLUMNS.map((col) => [col, sql.raw(`excluded."${col}"`)])) })
      .run()
    return rows
  }

  /** Legacy `Feed.createFeedFor*`: the feed and its episodes in one transaction; null (logged) when it fails. */
  private createFeed(feedObj: FeedObj, entity: { item: LibraryItemExpanded } | { books: BookItem[] }, options: FeedOptions): FeedWithEpisodes | null {
    const now = new Date()
    const feed: FeedRow = { ...feedObj, ...feedOptionsOf(options), id: crypto.randomUUID(), description: feedObj.description ?? null, createdAt: now, updatedAt: now }
    try {
      return this.db.transaction(
        (tx) => {
          tx.insert(feeds).values(feed).run()
          return { ...feed, feedEpisodes: this.writeEpisodes(tx, this.episodesFor(entity, feed, options.slug, []), now) }
        },
        { behavior: 'immediate' }
      )
    } catch (error) {
      logger.error(`[Feed] Error creating feed for ${feed.entityType} ${feed.entityId}`, error)
      return null
    }
  }

  /** Tells the users who may access the entity's library and learn of the feed (`feedAccess`; legacy: the library only). */
  private async opened(feed: FeedWithEpisodes | null, libraryId: string | null): Promise<FeedWithEpisodes | null> {
    if (feed) {
      logger.info(`[RssFeedManager] Opened RSS feed "${feed.feedURL}"`)
      const mayLearn = await feedAccess(this.db, [feed])
      this.realtime.emitter('rss_feed_open', feedToOldJSONMinified(feed), (user) => canAccessLibrary(user, libraryId!) && mayLearn(feed, user))
    }
    return feed
  }

  /** Legacy `RssFeedManager.openFeedForItem`. */
  async openFeedForItem(userId: string, item: LibraryItemExpanded, options: FeedOptions): Promise<FeedWithEpisodes | null> {
    logger.info(`[RssFeedManager] Creating RSS feed for item ${item.id} "${item.media.title}"`)
    return this.opened(this.createFeed(this.feedObjForLibraryItem(userId, item, options.slug, options.serverAddress), { item }, options), item.libraryId)
  }

  /** Legacy `RssFeedManager.openFeedForCollection`. */
  async openFeedForCollection(userId: string, entity: { collection: { id: string; name: string | null; description: string | null; updatedAt: Date; libraryId: string | null }; items: BookItem[] }, options: FeedOptions): Promise<FeedWithEpisodes | null> {
    logger.info(`[RssFeedManager] Creating RSS feed for collection "${entity.collection.name}"`)
    const { feedObj, booksWithTracks } = this.feedObjForCollection(userId, entity.collection, entity.items, options.slug, options.serverAddress)
    return this.opened(this.createFeed(feedObj, { books: booksWithTracks }, options), entity.collection.libraryId)
  }

  /** Legacy `RssFeedManager.openFeedForSeries`. */
  async openFeedForSeries(userId: string, entity: { series: SeriesRow; items: BookItem[] }, options: FeedOptions): Promise<FeedWithEpisodes | null> {
    logger.info(`[RssFeedManager] Creating RSS feed for series "${entity.series.name}"`)
    const { feedObj, booksWithTracks } = this.feedObjForSeries(userId, entity.series, entity.items, options.slug, options.serverAddress)
    return this.opened(this.createFeed(feedObj, { books: booksWithTracks }, options), entity.series.libraryId)
  }

  private async feedOwner(feed: FeedRow) {
    return feed.userId ? await this.db.select().from(users).where(eq(users.id, feed.userId)).get() : undefined
  }

  /**
   * Book items of a collection or series feed's entity, split into the books the feed's owner may open and the others (P2-R41: legacy
   * published every book; a feed whose owner is gone holds none); null when the entity is gone.
   */
  private async entityBooks(feed: FeedRow): Promise<EntityBooks | null> {
    const owner = await this.feedOwner(feed)
    const split = (all: BookItem[]) => {
      const items = owner ? all.filter((item) => checkCanAccessLibraryItem(owner, item)) : []
      return { items, hidden: all.filter((item) => !items.includes(item)) }
    }
    if (feed.entityType === 'collection') {
      const expanded = await this.collections.getCollectionExpandedById(feed.entityId!)
      return expanded && { kind: 'collection', row: expanded.collection, ...split(expanded.items.filter((item): item is BookItem => !isPodcastMedia(item.media))) }
    }
    const expanded = await this.getSeriesExpandedById(feed.entityId!)
    return expanded && { kind: 'series', row: expanded.series, ...split(expanded.items) }
  }

  /**
   * P2-R42: whether a collection or series feed's episode or cover file belongs to a book the feed's owner may not open (every book
   * when the owner is gone). The book is found by its library item path, which holds the file (or is the file, for a single-file item),
   * or by its cover path, so a range request does not load the entity. False for an item feed, and when no book holds the file (legacy
   * serves it).
   */
  async fileHidden(feed: FeedRow, filePath: string): Promise<boolean> {
    if (feed.entityType !== 'collection' && feed.entityType !== 'series') return false
    const owner = await this.feedOwner(feed)
    const holders = await this.db
      .select({ libraryId: libraryItems.libraryId, explicit: books.explicit, tags: books.tags })
      .from(libraryItems)
      .innerJoin(books, eq(books.id, libraryItems.mediaId))
      .where(and(eq(libraryItems.mediaType, 'book'), sql`(${libraryItems.path} = ${filePath} OR substr(${filePath}, 1, length(${libraryItems.path}) + 1) = ${libraryItems.path} || '/' OR ${books.coverPath} = ${filePath})`))
    return holders.some(({ libraryId, explicit, tags }) => !owner || !checkCanAccessLibraryItem(owner, { libraryId, media: { explicit, tags } }))
  }

  /**
   * Legacy `RssFeedManager.checkFeedRequiresUpdate`: the entity (or one of its books) changed since the feed was built, or the number
   * of tracks differs; also when an episode belongs to a book the owner may no longer open (P2-R41). Throws, as legacy does, for
   * another entity type or an entity that is gone.
   */
  async checkFeedRequiresUpdate(feed: FeedWithEpisodes): Promise<boolean> {
    if (feed.entityType === 'libraryItem') {
      const item = await this.db.select({ updatedAt: libraryItems.updatedAt, mediaId: libraryItems.mediaId, mediaType: libraryItems.mediaType }).from(libraryItems).where(eq(libraryItems.id, feed.entityId!)).get()
      if (!item) throw new Error(`Feed ${feed.id}: library item ${feed.entityId} not found`)
      let newEntityUpdatedAt = item.updatedAt
      if (item.mediaType === 'podcast') {
        const episode = await this.db.select({ updatedAt: podcastEpisodes.updatedAt }).from(podcastEpisodes).where(eq(podcastEpisodes.podcastId, item.mediaId!)).orderBy(desc(podcastEpisodes.updatedAt)).get()
        newEntityUpdatedAt = later(newEntityUpdatedAt, episode?.updatedAt)
      } else {
        const book = await this.db.select({ updatedAt: books.updatedAt }).from(books).where(eq(books.id, item.mediaId!)).get()
        newEntityUpdatedAt = later(newEntityUpdatedAt, book?.updatedAt)
      }
      return newEntityUpdatedAt > (feed.entityUpdatedAt ?? new Date(0))
    }
    if (feed.entityType === 'collection' || feed.entityType === 'series') {
      const loaded = await this.entityBooks(feed)
      if (!loaded) throw new Error(`Feed ${feed.id}: ${feed.entityType} ${feed.entityId} not found`)
      const totalBookTracks = loaded.items.reduce((total, item) => total + bookIncludedAudioFiles(item.media).length, 0)
      if (feed.feedEpisodes.length !== totalBookTracks) return true
      // P2-R41: an episode of a book the owner may no longer open (a swap of books with equal track counts would not change the count).
      const hiddenPaths = new Set(loaded.hidden.flatMap((item) => bookTracklist(item.media, item.id).map((track) => track.metadata.path)))
      if (feed.feedEpisodes.some((ep) => ep.filePath !== null && hiddenPaths.has(ep.filePath))) return true
      const newEntityUpdatedAt = loaded.items.reduce((mostRecent, item) => later(mostRecent, later(item.media.updatedAt, item.updatedAt)), loaded.row.updatedAt)
      return newEntityUpdatedAt > (feed.entityUpdatedAt ?? new Date(0))
    }
    throw new Error('Invalid feed entity type')
  }

  /**
   * Legacy `Feed.updateFeedForEntity`: rebuild the feed from its entity (keeping its feed options), upsert the episodes (an episode
   * keeps its id when its file is still there) and remove the others. Null when the entity type is unknown or the write fails;
   * throws, as legacy does, when the entity is gone or a series has no audio left.
   */
  async updateFeedForEntity(feed: FeedWithEpisodes): Promise<FeedWithEpisodes | null> {
    let feedObj: FeedObj
    let entity: { item: LibraryItemExpanded } | { books: BookItem[] }
    if (feed.entityType === 'libraryItem') {
      const item = await this.libraryItems.getExpandedById(feed.entityId!)
      if (!item) throw new Error(`Feed ${feed.id}: library item ${feed.entityId} not found`)
      feedObj = this.feedObjForLibraryItem(feed.userId, item, feed.slug!, feed.serverAddress!)
      entity = { item }
    } else if (feed.entityType === 'collection' || feed.entityType === 'series') {
      const loaded = await this.entityBooks(feed)
      if (!loaded) throw new Error(`Feed ${feed.id}: ${feed.entityType} ${feed.entityId} not found`)
      const built = loaded.kind === 'collection' ? this.feedObjForCollection(feed.userId, loaded.row, loaded.items, feed.slug!, feed.serverAddress!) : this.feedObjForSeries(feed.userId, loaded.row, loaded.items, feed.slug!, feed.serverAddress!)
      feedObj = built.feedObj
      entity = { books: built.booksWithTracks }
    } else {
      logger.error(`[Feed] Invalid entity type ${feed.entityType} for feed ${feed.id}`)
      return null
    }

    const now = new Date()
    // Sequelize's `update` writes only the changed keys, and `updatedAt` only when one changed.
    const same = (a: unknown, b: unknown) => (a instanceof Date && b instanceof Date ? a.valueOf() === b.valueOf() : (a ?? null) === (b ?? null))
    const changed = Object.fromEntries(Object.entries(feedObj).filter(([key, value]) => !same(value, feed[key as keyof FeedRow])))
    const updatedFeed: FeedRow = { ...feed, ...changed, ...(Object.keys(changed).length ? { updatedAt: now } : {}) }
    try {
      return this.db.transaction(
        (tx) => {
          if (Object.keys(changed).length) tx.update(feeds).set({ ...changed, updatedAt: now }).where(eq(feeds.id, feed.id)).run()
          const episodes = this.writeEpisodes(tx, this.episodesFor(entity, updatedFeed, feed.slug!, feed.feedEpisodes), now)
          const toRemove = feed.feedEpisodes.map((ep) => ep.id).filter((id) => !episodes.some((ep) => ep.id === id))
          if (toRemove.length) {
            logger.info(`[Feed] Removing ${toRemove.length} episodes from feed ${feed.id}`)
            tx.delete(feedEpisodes).where(inArray(feedEpisodes.id, toRemove)).run()
          }
          return { ...updatedFeed, feedEpisodes: episodes }
        },
        { behavior: 'immediate' }
      )
    } catch (error) {
      logger.error(`[Feed] Error updating feed ${feed.entityId}`, error)
      return null
    }
  }

  /** Legacy `RssFeedManager.handleCloseFeed` (S7 `FeedCore`). */
  closeFeed(feed: FeedRow): Promise<void> {
    return this.feedCore.closeFeed(feed)
  }
}
