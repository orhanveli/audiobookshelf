import { and, eq, sql } from 'drizzle-orm'
import type { Db } from '../../db'
import { authors, bookAuthors, books, bookSeries, libraryItems, podcastEpisodes, podcasts, series, type AuthorRow, type PodcastEpisodeRow } from '../../db/schema'
import { logger } from '../../lib/logger'
import { nameToLastFirst } from '../../lib/parse-full-name'
import { getTitleIgnorePrefix, sortingPrefixes } from '../../lib/sorting'
import type { Plan3Ports } from '../../ports'
import { authorToOldJSON } from '../../serializers/author'
import { libraryItemToOldJSONExpanded } from '../../serializers/library-item'
import { seriesToOldJSON } from '../../serializers/series'
import type { FilterDataCache } from '../filter-data-cache'
import type { LibraryWithFolders } from '../libraries'
import { isPodcastMedia, type BookExpanded, type LibraryItemExpanded, type LibraryItemService, type PodcastExpanded } from '../library-items'
import type { SettingsService } from '../settings'
import type { BookFinder } from './book-finder'
import type { Raw } from './http'
import type { PodcastFinder } from './podcast-finder'

/** Legacy `@typedef QuickMatchOptions` (`Scanner.js:16-25`). */
export interface QuickMatchOptions {
  provider?: string
  title?: string
  author?: string
  isbn?: string
  asin?: string
  overrideCover?: boolean
  overrideDetails?: boolean
}

/** What a match needs of A2's bag (`deps.areas.items`), passed at request time. */
export interface MatchItems {
  uploadCoverFromUrl(item: LibraryItemExpanded, url: string): Promise<{ cover: string } | { error: string }>
  checkRemoveAuthorsWithNoBooks(authorIds: string[]): Promise<void>
  checkRemoveEmptySeries(seriesIds: string[]): Promise<void>
}

/** A6's feed reader (`lib/podcast-feed.ts` `getPodcastFeed`, `findMatchingEpisodesInFeed`), bound to the server config. */
export interface PodcastFeedReader {
  getPodcastFeed(feedUrl: string): Promise<{ episodes?: RssEpisode[] } | null>
  findMatchingEpisodesInFeed(feed: { episodes?: RssEpisode[] }, searchTitle: string, threshold: number): Array<{ episode: RssEpisode }> | null
}
/** The parts of A6's `RssPodcastEpisode` `updateEpisodeWithMatch` reads. */
export interface RssEpisode {
  title?: string
  subtitle?: string
  description?: string
  enclosure?: { url?: string; length?: string | number; type?: string } | null
  episode?: string
  episodeType?: string
  season?: string
  pubDate?: string
  publishedAt?: number | null
}

/** Legacy throws here and its `unhandledRejection` handler exits the process (`Server.js:248-251`); the request fails instead (P2-R26). */
export class MatchCrash extends Error {}

export type QuickMatchResult = { warning: string } | { updated: boolean; libraryItem: unknown }

export interface QuickMatchDeps {
  db: Db
  settings: SettingsService
  libraryItems: LibraryItemService
  filterData: FilterDataCache
  ports: Pick<Plan3Ports, 'realtime' | 'tasks' | 'scan'>
  bookFinder: BookFinder
  podcastFinder: PodcastFinder
  podcastFeeds: PodcastFeedReader
}

type BookItem = LibraryItemExpanded & { media: BookExpanded }
type PodcastItem = LibraryItemExpanded & { media: PodcastExpanded }

/** Sequelize `set` marks a column changed only for a new value: deep equality for JSON, time for dates. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a instanceof Date || b instanceof Date) return a != null && b != null && new Date(a as Date).getTime() === new Date(b as Date).getTime()
  if (typeof a === 'object' && a !== null) return JSON.stringify(a) === JSON.stringify(b)
  return a === b
}

/** `instance.set(payload)` on a media or episode row held in memory: sets the columns it has and answers the ones that changed. */
function setColumns(row: Record<string, unknown>, columns: Set<string>, payload: Record<string, unknown>): Record<string, unknown> {
  const changes: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(payload)) {
    // Sequelize ignores a key the model has no attribute for (the podcast payload's `feedUrl`, `imageUrl`, `itunesPageUrl`)
    if (!columns.has(key)) continue
    if (!sameValue(row[key], value)) changes[key] = value
    row[key] = value
  }
  return changes
}

const BOOK_COLUMNS = new Set(Object.keys(books))
const PODCAST_COLUMNS = new Set(Object.keys(podcasts))
const EPISODE_COLUMNS = new Set(Object.keys(podcastEpisodes))
const toList = (value: string) =>
  value
    .split(',')
    .map((v) => v.trim())
    .filter((v) => !!v)

/** Legacy `scanner/Scanner.js` quick match (`:37-571`): one item, its podcast episodes, and a whole library. */
export class QuickMatch {
  constructor(private readonly deps: QuickMatchDeps) {}

  /** `Scanner.quickMatchLibraryItem` (`:37`). Changes the item in place, as legacy's Sequelize instance is. `options` is changed too. */
  async quickMatchLibraryItem(items: MatchItems, item: LibraryItemExpanded, options: QuickMatchOptions = {}): Promise<QuickMatchResult> {
    const provider = options.provider || 'google'
    const searchTitle = options.title || item.media.title
    // `Book.authorName`; a podcast has no such getter, so its search author is undefined
    const searchAuthor = options.author || (isPodcastMedia(item.media) ? undefined : item.media.authors.map((a) => a.name).join(', '))

    // If overrideCover and overrideDetails is not sent in options than use the server setting to determine if we should override
    if (options.overrideCover === undefined && options.overrideDetails === undefined && this.deps.settings.serverSettings.scannerPreferMatchedMetadata) {
      options.overrideCover = true
      options.overrideDetails = true
    }

    let updatePayload: Record<string, unknown> = {}
    let hasUpdated = false
    let coverChanged = false

    if (!isPodcastMedia(item.media)) {
      const book = item as BookItem
      const searchISBN = options.isbn || book.media.isbn
      const searchASIN = options.asin || book.media.asin || undefined

      const results = await this.deps.bookFinder.search(item, provider, searchTitle ?? '', searchAuthor ?? '', searchISBN, searchASIN ?? undefined, { maxFuzzySearches: 2 })
      if (!results.length) return { warning: `No ${provider} match found` }
      const matchData = results[0]

      // Update cover if not set OR overrideCover flag
      if (matchData.cover && (!book.media.coverPath || options.overrideCover)) {
        coverChanged = await this.downloadCover(items, item, matchData.cover)
        if (coverChanged) hasUpdated = true
      }

      const built = await this.quickMatchBookBuildUpdatePayload(items, book, matchData, options)
      updatePayload = built.updatePayload
      if (built.hasSeriesUpdates || built.hasAuthorUpdates) hasUpdated = true
    } else {
      // Podcast quick match
      const results = await this.deps.podcastFinder.search(searchTitle ?? '')
      // `PodcastFinder.search` answers null for an empty title and legacy reads `.length` of it
      if (!results) throw new MatchCrash(`[Scanner] quickMatchLibraryItem: podcast search for an empty title`)
      if (!results.length) return { warning: `No ${provider} match found` }
      const matchData = results[0] as Raw

      if (matchData.cover && (!item.media.coverPath || options.overrideCover)) {
        coverChanged = await this.downloadCover(items, item, matchData.cover)
        if (coverChanged) hasUpdated = true
      }

      updatePayload = this.quickMatchPodcastBuildUpdatePayload(item as PodcastItem, matchData, options)
    }

    let mediaChanges: Record<string, unknown> = {}
    if (Object.keys(updatePayload).length) {
      logger.debug('[Scanner] Updating details with payload', updatePayload)
      mediaChanges = setColumns(item.media as unknown as Record<string, unknown>, isPodcastMedia(item.media) ? PODCAST_COLUMNS : BOOK_COLUMNS, updatePayload)
      if (Object.keys(mediaChanges).length) {
        logger.debug(`[Scanner] Updating library item "${item.media.title}" keys`, Object.keys(mediaChanges))
        hasUpdated = true
      }
    }

    if (hasUpdated) {
      if (isPodcastMedia(item.media) && item.media.feedURL) {
        // Quick match all unmatched podcast episodes
        await this.quickMatchPodcastEpisodes(item, options)
      }

      // `media.changed('coverPath', true)`: the cover path is written even when it is the same
      if (coverChanged) mediaChanges.coverPath = item.media.coverPath
      await this.saveMedia(item, mediaChanges)

      item.updatedAt = new Date()
      await this.deps.db.update(libraryItems).set({ updatedAt: item.updatedAt }).where(eq(libraryItems.id, item.id))

      await this.deps.libraryItems.saveMetadataFile(item)

      this.deps.ports.realtime.libraryItemEmitter('item_updated', item)
    }

    return { updated: hasUpdated, libraryItem: libraryItemToOldJSONExpanded(item) }
  }

  /** `CoverManager.downloadCoverFromUrlNew` through A2; answers whether the item's cover path was set. */
  private async downloadCover(items: MatchItems, item: LibraryItemExpanded, cover: string): Promise<boolean> {
    logger.debug(`[Scanner] Updating cover "${cover}"`)
    const coverResult = await items.uploadCoverFromUrl(item, cover)
    if ('error' in coverResult) {
      logger.warn(`[Scanner] Match cover "${cover}" failed to use: ${coverResult.error}`)
      return false
    }
    item.media.coverPath = coverResult.cover
    return true
  }

  /** `media.save()`: the changed columns and `updatedAt`; nothing when nothing changed. */
  private async saveMedia(item: LibraryItemExpanded, changes: Record<string, unknown>) {
    if (!Object.keys(changes).length) return
    item.media.updatedAt = new Date()
    const table = isPodcastMedia(item.media) ? podcasts : books
    await this.deps.db
      .update(table)
      .set({ ...changes, updatedAt: item.media.updatedAt } as never)
      .where(eq(table.id, item.media.id))
  }

  /** `Scanner.quickMatchPodcastBuildUpdatePayload` (`:144`). */
  quickMatchPodcastBuildUpdatePayload(item: PodcastItem, matchData: Raw, options: QuickMatchOptions): Record<string, unknown> {
    const updatePayload: Record<string, unknown> = {}
    const media = item.media as unknown as Record<string, unknown>

    const matchDataTransformed: Record<string, Raw> = {
      title: matchData.title || null,
      author: matchData.artistName || null,
      genres: matchData.genres || [],
      itunesId: matchData.id || null,
      itunesPageUrl: matchData.pageUrl || null,
      itunesArtistId: matchData.artistId || null,
      releaseDate: matchData.releaseDate || null,
      imageUrl: matchData.cover || null,
      feedUrl: matchData.feedUrl || null,
      description: matchData.descriptionPlain || null
    }

    for (const key in matchDataTransformed) {
      const value = matchDataTransformed[key]
      if (!value) continue
      if (key === 'genres') {
        if (!item.media.genres?.length || options.overrideDetails) {
          let genresArray: unknown[] = []
          if (Array.isArray(value)) genresArray = [...value]
          else {
            // Genres should always be passed in as an array but just incase handle a string
            logger.warn(`[Scanner] quickMatch genres is not an array ${value}`)
            genresArray = toList(value)
          }
          updatePayload[key] = genresArray
        }
      } else if (media[key] !== value && (!media[key] || options.overrideDetails)) {
        updatePayload[key] = value
      }
    }
    return updatePayload
  }

  /** `Scanner.quickMatchBookBuildUpdatePayload` (`:192`). */
  async quickMatchBookBuildUpdatePayload(items: MatchItems, item: BookItem, matchData: Raw, options: QuickMatchOptions) {
    const { db, ports, filterData } = this.deps
    const media = item.media
    const mediaValues = media as unknown as Record<string, unknown>
    // Update media metadata if not set OR overrideDetails flag
    const detailKeysToUpdate = ['title', 'subtitle', 'description', 'narrator', 'publisher', 'publishedYear', 'genres', 'tags', 'language', 'explicit', 'abridged', 'asin', 'isbn']
    const updatePayload: Record<string, unknown> = {}

    for (const key in matchData) {
      if (!matchData[key] || !detailKeysToUpdate.includes(key)) continue
      if (key === 'narrator') {
        if (!media.narrators?.length || options.overrideDetails) updatePayload.narrators = toList(matchData[key])
      } else if (key === 'genres') {
        if (!media.genres?.length || options.overrideDetails) {
          let genresArray: unknown[] = []
          if (Array.isArray(matchData[key])) genresArray = [...matchData[key]]
          else {
            // Genres should always be passed in as an array but just incase handle a string
            logger.warn(`[Scanner] quickMatch genres is not an array ${matchData[key]}`)
            genresArray = toList(matchData[key])
          }
          updatePayload[key] = genresArray
        }
      } else if (key === 'tags') {
        if (!media.tags?.length || options.overrideDetails) updatePayload[key] = Array.isArray(matchData[key]) ? [...matchData[key]] : toList(matchData[key])
      } else if (!mediaValues[key] || options.overrideDetails) {
        updatePayload[key] = matchData[key]
      }
    }

    // Add or set author if not set
    let hasAuthorUpdates = false
    if (matchData.author && (!media.authors.length || options.overrideDetails)) {
      if (!Array.isArray(matchData.author)) matchData.author = toList(matchData.author)
      const authorNames = matchData.author as string[]
      const authorIdsRemoved: string[] = []
      for (const authorName of authorNames) {
        const existingAuthor = media.authors.find((a) => a.name?.toLowerCase() === authorName.toLowerCase())
        if (!existingAuthor) {
          let author = await this.getAuthorByNameAndLibrary(authorName, item.libraryId!)
          if (!author) {
            const now = new Date()
            author = (
              await db
                .insert(authors)
                .values({ id: crypto.randomUUID(), name: authorName, lastFirst: authorName ? nameToLastFirst(authorName) : null, libraryId: item.libraryId, createdAt: now, updatedAt: now })
                .returning()
            )[0]!
            ports.realtime.emitter('author_added', authorToOldJSON(author))
            // Update filter data
            filterData.addAuthorToFilterData(item.libraryId!, author.name!, author.id)
          }
          // The unique (bookId, authorId) index: legacy catches SequelizeUniqueConstraintError
          const created = await db.insert(bookAuthors).values({ id: crypto.randomUUID(), authorId: author.id, bookId: media.id, createdAt: new Date() }).onConflictDoNothing().returning()
          media.authors.push(author)
          hasAuthorUpdates = true
          if (created.length) logger.info(`[Scanner] quickMatchBookBuildUpdatePayload: Added author "${author.name}" to "${media.title}"`)
        }
        const authorsRemoved = media.authors.filter((a) => !authorNames.find((ma) => ma.toLowerCase() === a.name?.toLowerCase()))
        if (authorsRemoved.length) {
          for (const author of authorsRemoved) {
            await db.delete(bookAuthors).where(and(eq(bookAuthors.authorId, author.id), eq(bookAuthors.bookId, media.id)))
            media.authors = media.authors.filter((a) => a.id !== author.id)
            authorIdsRemoved.push(author.id)
            logger.info(`[Scanner] quickMatchBookBuildUpdatePayload: Removed author "${author.name}" from "${media.title}"`)
          }
          hasAuthorUpdates = true
        }
      }

      // For all authors removed from book, check if they are empty now and should be removed
      if (authorIdsRemoved.length) await items.checkRemoveAuthorsWithNoBooks(authorIdsRemoved)
    }

    // Add or set series if not set
    let hasSeriesUpdates = false
    if (matchData.series && (!media.series.length || options.overrideDetails)) {
      if (!Array.isArray(matchData.series)) matchData.series = [{ series: matchData.series, sequence: matchData.sequence }]
      const seriesMatches = matchData.series as Array<{ series: string; sequence?: string | null }>
      const seriesIdsRemoved: string[] = []
      for (const seriesMatchItem of seriesMatches) {
        const existingSeries = media.series.find((s) => s.name?.toLowerCase() === seriesMatchItem.series.toLowerCase())
        if (existingSeries) {
          if (existingSeries.bookSeries.sequence !== seriesMatchItem.sequence) {
            existingSeries.bookSeries.sequence = seriesMatchItem.sequence ?? null
            await db.update(bookSeries).set({ sequence: existingSeries.bookSeries.sequence }).where(eq(bookSeries.id, existingSeries.bookSeries.id))
            logger.info(`[Scanner] quickMatchBookBuildUpdatePayload: Updated series sequence for "${existingSeries.name}" to ${seriesMatchItem.sequence} in "${media.title}"`)
            hasSeriesUpdates = true
          }
        } else {
          let seriesItem = await this.getSeriesByNameAndLibrary(seriesMatchItem.series, item.libraryId!)
          if (!seriesItem) {
            const now = new Date()
            const inserted = await db
              .insert(series)
              .values({ id: crypto.randomUUID(), name: seriesMatchItem.series, nameIgnorePrefix: getTitleIgnorePrefix(seriesMatchItem.series, sortingPrefixes()), libraryId: item.libraryId, createdAt: now, updatedAt: now })
              .onConflictDoNothing()
              .returning()
            // The unique (name, libraryId) index: legacy catches SequelizeUniqueConstraintError and loads the exact name
            seriesItem =
              inserted[0] ??
              (
                await db
                  .select()
                  .from(series)
                  .where(and(eq(series.name, seriesMatchItem.series), eq(series.libraryId, item.libraryId!)))
              )[0]
            if (!seriesItem) throw new MatchCrash(`[Scanner] series "${seriesMatchItem.series}" could not be created`)
            if (inserted[0]) {
              // Update filter data
              filterData.addSeriesToFilterData(item.libraryId!, seriesItem.name!, seriesItem.id)
              ports.realtime.emitter('series_added', seriesToOldJSON(seriesItem))
            }
          }
          const created = await db
            .insert(bookSeries)
            .values({ id: crypto.randomUUID(), seriesId: seriesItem.id, bookId: media.id, sequence: seriesMatchItem.sequence ?? null, createdAt: new Date() })
            .onConflictDoNothing()
            .returning()
          const link =
            created[0] ??
            (
              await db
                .select()
                .from(bookSeries)
                .where(and(eq(bookSeries.seriesId, seriesItem.id), eq(bookSeries.bookId, media.id)))
            )[0]!
          if (created[0]) logger.info(`[Scanner] quickMatchBookBuildUpdatePayload: Added series "${seriesItem.name}" to "${media.title}"`)
          media.series.push({ ...seriesItem, bookSeries: link })
          hasSeriesUpdates = true
        }
        const seriesRemoved = media.series.filter((s) => !seriesMatches.find((ms) => ms.series.toLowerCase() === s.name?.toLowerCase()))
        if (seriesRemoved.length) {
          for (const removed of seriesRemoved) {
            await db.delete(bookSeries).where(eq(bookSeries.id, removed.bookSeries.id))
            media.series = media.series.filter((s) => s.id !== removed.id)
            seriesIdsRemoved.push(removed.id)
            logger.info(`[Scanner] quickMatchBookBuildUpdatePayload: Removed series "${removed.name}" from "${media.title}"`)
          }
          hasSeriesUpdates = true
        }
      }

      // For all series removed from book, check if it is empty now and should be removed
      if (seriesIdsRemoved.length) await items.checkRemoveEmptySeries(seriesIdsRemoved)
    }

    return { updatePayload, hasSeriesUpdates, hasAuthorUpdates }
  }

  /** `Author.getByNameAndLibrary`: SQLite `lower(name)` against JavaScript's lower case. */
  private async getAuthorByNameAndLibrary(name: string, libraryId: string): Promise<AuthorRow | undefined> {
    return (
      await this.deps.db
        .select()
        .from(authors)
        .where(and(sql`lower(${authors.name}) = ${name.toLowerCase()}`, eq(authors.libraryId, libraryId)))
        .limit(1)
    )[0]
  }

  /** `Series.getByNameAndLibrary`. */
  private async getSeriesByNameAndLibrary(name: string, libraryId: string) {
    return (
      await this.deps.db
        .select()
        .from(series)
        .where(and(sql`lower(${series.name}) = ${name.toLowerCase()}`, eq(series.libraryId, libraryId)))
        .limit(1)
    )[0]
  }

  /**
   * `Scanner.quickMatchPodcastEpisodes` (`:384`): updates the item's episodes in place and answers how many changed. With episodes to
   * match and no feed URL legacy calls `getPodcastFeed(null)`, which throws, and the process exits: this rejects with `MatchCrash`.
   */
  async quickMatchPodcastEpisodes(item: LibraryItemExpanded, options: QuickMatchOptions = {}): Promise<number> {
    if (!isPodcastMedia(item.media)) return 0
    const media = item.media
    // Only quick match episodes that are not already matched
    const episodesToQuickMatch = media.podcastEpisodes.filter((ep) => !ep.enclosureURL)
    if (!episodesToQuickMatch.length) return 0

    if (!media.feedURL) throw new MatchCrash(`[Scanner] quickMatchPodcastEpisodes: podcast "${media.title}" has no feed URL`)
    const feed = await this.deps.podcastFeeds.getPodcastFeed(media.feedURL)
    if (!feed) {
      logger.error(`[Scanner] quickMatchPodcastEpisodes: Unable to quick match episodes feed not found for "${media.feedURL}"`)
      return 0
    }

    let numEpisodesUpdated = 0
    for (const episode of episodesToQuickMatch) {
      const episodeMatches = this.deps.podcastFeeds.findMatchingEpisodesInFeed(feed, episode.title ?? '', 0.1)
      if (episodeMatches?.length) {
        const wasUpdated = await this.updateEpisodeWithMatch(episode, episodeMatches[0]!.episode, options)
        if (wasUpdated) numEpisodesUpdated++
      }
    }
    if (numEpisodesUpdated) logger.info(`[Scanner] quickMatchPodcastEpisodes: Updated ${numEpisodesUpdated} episodes for "${media.title}"`)
    return numEpisodesUpdated
  }

  /** `Scanner.updateEpisodeWithMatch` (`:420`): the episode row is changed in place. */
  async updateEpisodeWithMatch(episode: PodcastEpisodeRow, episodeToMatch: RssEpisode, options: QuickMatchOptions = {}): Promise<boolean> {
    logger.debug(`[Scanner] quickMatchPodcastEpisodes: Found episode match for "${episode.title}" => ${episodeToMatch.title}`)
    const matchDataTransformed: Record<string, unknown> = {
      title: episodeToMatch.title || '',
      subtitle: episodeToMatch.subtitle || '',
      description: episodeToMatch.description || '',
      enclosureURL: episodeToMatch.enclosure?.url || null,
      enclosureSize: episodeToMatch.enclosure?.length || null,
      enclosureType: episodeToMatch.enclosure?.type || null,
      episode: episodeToMatch.episode || '',
      episodeType: episodeToMatch.episodeType || 'full',
      season: episodeToMatch.season || '',
      pubDate: episodeToMatch.pubDate || '',
      publishedAt: episodeToMatch.publishedAt
    }
    const row = episode as unknown as Record<string, unknown>
    const updatePayload: Record<string, unknown> = {}
    for (const key in matchDataTransformed) {
      const value = matchDataTransformed[key]
      if (value && row[key] !== value && (!row[key] || options.overrideDetails)) updatePayload[key] = value
    }

    if (Object.keys(updatePayload).length) {
      // Sequelize keeps a DATE as a Date
      if (typeof updatePayload.publishedAt === 'number') updatePayload.publishedAt = new Date(updatePayload.publishedAt)
      const changes = setColumns(row, EPISODE_COLUMNS, updatePayload)
      if (Object.keys(changes).length) {
        logger.debug(`[Scanner] quickMatchPodcastEpisodes: Updating episode "${episode.title}" keys`, Object.keys(changes))
        episode.updatedAt = new Date()
        await this.deps.db
          .update(podcastEpisodes)
          .set({ ...changes, updatedAt: episode.updatedAt } as never)
          .where(eq(podcastEpisodes.id, episode.id))
        return true
      }
    }
    return false
  }

  /** `LibraryItem.getLibraryItemsIncrement(offset, limit, { libraryId })` (`LibraryItem.js:94`): no order, so rowid order. */
  private async getLibraryItemsIncrement(offset: number, limit: number, libraryId: string): Promise<LibraryItemExpanded[]> {
    const ids = (
      await this.deps.db
        .select({ id: libraryItems.id })
        .from(libraryItems)
        .where(eq(libraryItems.libraryId, libraryId))
        .orderBy(sql`${libraryItems}.rowid`)
        .limit(limit)
        .offset(offset)
    ).map((r) => r.id)
    if (!ids.length) return []
    const loaded = new Map((await this.deps.libraryItems.findAllExpandedWhere({ ids })).map((item) => [item.id, item]))
    return ids.flatMap((id) => loaded.get(id) ?? [])
  }

  /** `Scanner.matchLibraryItemsChunk` (`:462`): false when the match was canceled. */
  private async matchLibraryItemsChunk(items: MatchItems, library: LibraryWithFolders, libraryItemsChunk: LibraryItemExpanded[], scan: { resultsUpdated: number }): Promise<boolean> {
    const settings = (library.settings ?? {}) as { skipMatchingMediaWithAsin?: boolean; skipMatchingMediaWithIsbn?: boolean }
    for (let i = 0; i < libraryItemsChunk.length; i++) {
      const libraryItem = libraryItemsChunk[i]!
      const media = libraryItem.media as BookExpanded

      if (media.asin && settings.skipMatchingMediaWithAsin) {
        logger.debug(`[Scanner] matchLibraryItems: Skipping "${media.title}" because it already has an ASIN (${i + 1} of ${libraryItemsChunk.length})`)
        continue
      }
      if (media.isbn && settings.skipMatchingMediaWithIsbn) {
        logger.debug(`[Scanner] matchLibraryItems: Skipping "${media.title}" because it already has an ISBN (${i + 1} of ${libraryItemsChunk.length})`)
        continue
      }

      logger.debug(`[Scanner] matchLibraryItems: Quick matching "${media.title}" (${i + 1} of ${libraryItemsChunk.length})`)
      const result = await this.quickMatchLibraryItem(items, libraryItem, { provider: library.provider ?? undefined })
      if ('warning' in result) logger.warn(`[Scanner] matchLibraryItems: Match warning ${result.warning} for library item "${media.title}"`)
      else if (result.updated) scan.resultsUpdated++

      if (this.deps.ports.scan.isScanCanceled(library.id)) {
        logger.info(`[Scanner] matchLibraryItems: Library match scan canceled for "${library.name}"`)
        return false
      }
    }
    return true
  }

  /** `Scanner.matchLibraryItems` (`:497`): quick match every item of a book library, in chunks of 100, as a `library-match-all` task. */
  async matchLibraryItems(items: MatchItems, library: LibraryWithFolders): Promise<void> {
    const { ports } = this.deps
    if (library.mediaType === 'podcast') {
      logger.error(`[Scanner] matchLibraryItems: Match all not supported for podcasts yet`)
      return
    }
    if (ports.scan.isScanning(library.id)) {
      logger.error(`[Scanner] Library "${library.name}" is already scanning`)
      return
    }

    const limit = 100
    let offset = 0

    // Legacy `LibraryScan` ('match'): only its counters and elapsed time reach the task
    const startedAt = Date.now()
    const scan = { resultsUpdated: 0 }
    ports.scan.addScanning(library.id)
    const task = ports.tasks.createAndAddTask('library-match-all', { text: `Matching books in "${library.name}"`, key: 'MessageTaskMatchingBooksInLibrary', subs: [library.name ?? ''] }, null, true, { libraryId: library.id })
    logger.info(`[Scanner] matchLibraryItems: Starting library match scan ${crypto.randomUUID()} for ${library.name}`)

    let hasMoreChunks = true
    let isCanceled = false
    while (hasMoreChunks) {
      const chunk = await this.getLibraryItemsIncrement(offset, limit, library.id)
      if (!chunk.length) break

      offset += limit
      hasMoreChunks = chunk.length === limit

      if (!(await this.matchLibraryItemsChunk(items, library, chunk, scan))) {
        isCanceled = true
        break
      }
    }

    if (offset === 0) {
      logger.error(`[Scanner] matchLibraryItems: Library has no items ${library.id}`)
      task.setFailed({ text: 'No items found', key: 'MessageNoItemsFound' })
    } else {
      task.data.scanResults = scanResults(scan.resultsUpdated, Date.now() - startedAt)
      if (isCanceled) task.setFinished({ text: 'Task canceled by user', key: 'MessageTaskCanceledByUser' })
      else task.setFinished(null, true)
    }

    ports.scan.removeScanning(library.id)
    ports.tasks.taskFinished(task)
  }
}

/** `LibraryScan.scanResults` of a match: nothing is added or missing. */
function scanResults(updated: number, elapsed: number) {
  const changesDetected = updated ? `${updated} updated` : 'No changes needed'
  return { added: 0, updated, missing: 0, elapsed, text: `${changesDetected} (${elapsedPretty(elapsed / 1000)})` }
}

/** Legacy `utils/index.js` `elapsedPretty`. */
function elapsedPretty(seconds: number): string {
  if (seconds > 0 && seconds < 1) return `${Math.floor(seconds * 1000)} ms`
  if (seconds < 60) return `${Math.floor(seconds)} sec`
  let minutes = Math.floor(seconds / 60)
  if (minutes < 70) return `${minutes} min`
  let hours = Math.floor(minutes / 60)
  minutes -= hours * 60
  let days = Math.floor(hours / 24)
  hours -= days * 24
  const timeParts: string[] = []
  if (days) timeParts.push(`${days} d`)
  if (hours || (days && minutes)) timeParts.push(`${hours} hr`)
  if (minutes) timeParts.push(`${minutes} min`)
  return timeParts.join(' ')
}
