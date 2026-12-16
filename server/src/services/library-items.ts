import { and, eq, inArray, sql } from 'drizzle-orm'
import { mkdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AppConfig } from '../config'
import type { Db } from '../db'
import type { LibraryFileObject } from '../db/json-types'
import {
  authors,
  bookAuthors,
  books,
  bookSeries,
  libraryItems,
  podcastEpisodes,
  podcasts,
  series,
  type AuthorRow,
  type BookRow,
  type BookSeriesRow,
  type LibraryItemRow,
  type PodcastEpisodeRow,
  type PodcastRow,
  type SeriesRow
} from '../db/schema'
import { logger } from '../lib/logger'
import { fileMetadataToJSON, getLibraryFileType } from '../serializers/files'
import type { SettingsService } from './settings'

export type BookExpanded = BookRow & { authors: AuthorRow[]; series: Array<SeriesRow & { bookSeries: BookSeriesRow }> }
export type PodcastExpanded = PodcastRow & { podcastEpisodes: PodcastEpisodeRow[] }
/** Legacy `LibraryItemExpanded` (`LibraryItem.getExpandedById`): the item row with its book (authors, series) or podcast (episodes) as `media`. */
export type LibraryItemExpanded = LibraryItemRow & { media: BookExpanded | PodcastExpanded }

export const isPodcastMedia = (media: BookExpanded | PodcastExpanded): media is PodcastExpanded => 'podcastEpisodes' in media

/** A query with a long `IN (...)` list is split so a whole-library load never nears SQLite's bound-parameter limit. */
const CHUNK = 500
const chunks = <T>(list: T[]): T[][] => Array.from({ length: Math.ceil(list.length / CHUNK) }, (_, i) => list.slice(i * CHUNK, (i + 1) * CHUNK))
const rowidOf = (table: object) => sql<number>`${table}.rowid`

export interface LoadedMedia {
  media: BookExpanded | PodcastExpanded
  /** `bookAuthors.createdAt` of the first author link, `-Infinity` without one (SQLite sorts NULL first). */
  firstAuthorLink: number
  firstSeriesLink: number
}

export class LibraryItemService {
  private readonly db: Db
  private readonly config: AppConfig
  private readonly settings: SettingsService

  constructor({ db, config, settings }: { db: Db; config: AppConfig; settings: SettingsService }) {
    this.db = db
    this.config = config
    this.settings = settings
  }

  /**
   * Legacy `LibraryItem.getExpandedById`: a book with `authors` ordered by `bookAuthors.createdAt` and `series` by
   * `bookSeries.createdAt`, or a podcast with its episodes. Legacy's episode include has no ORDER BY, which SQLite answers in table order.
   */
  async getExpandedById(libraryItemId: string): Promise<LibraryItemExpanded | null> {
    if (!libraryItemId) return null
    const item = (await this.db.select().from(libraryItems).where(eq(libraryItems.id, libraryItemId)).limit(1))[0]
    if (!item) {
      logger.error(`[LibraryItem] Library item not found with id "${libraryItemId}"`)
      return null
    }
    const loaded = (await loadMedia(this.db, [item])).get(item.id)
    return loaded ? { ...item, media: loaded.media } : null
  }

  /**
   * Legacy `LibraryItem.findAllExpandedWhere` for the filters callers use (`ids`, `libraryId`, ANDed). Legacy runs one joined
   * query whose only ORDER BY is the author and series link time, so items come in that order: items without authors first
   * (podcasts), then by their earliest author link, then series link, ties in table order. Episodes are a second query in table order.
   * An item whose book or podcast row is missing is left out.
   */
  async findAllExpandedWhere(where: { ids?: string[]; libraryId?: string }): Promise<LibraryItemExpanded[]> {
    const rows: Array<{ item: LibraryItemRow; rowid: number }> = []
    for (const ids of where.ids ? chunks([...new Set(where.ids)]) : [undefined]) {
      const conditions = [ids && inArray(libraryItems.id, ids), where.libraryId !== undefined && eq(libraryItems.libraryId, where.libraryId)].filter((c) => !!c)
      rows.push(...(await this.db.select({ item: libraryItems, rowid: rowidOf(libraryItems) }).from(libraryItems).where(and(...conditions))))
    }
    rows.sort((a, b) => a.rowid - b.rowid)
    const loaded = await loadMedia(this.db, rows.map((r) => r.item))
    return rows
      .flatMap(({ item }, order) => {
        const l = loaded.get(item.id)
        return l ? [{ item: { ...item, media: l.media }, authorAt: l.firstAuthorLink, seriesAt: l.firstSeriesLink, order }] : []
      })
      .sort((a, b) => (a.authorAt === b.authorAt ? (a.seriesAt === b.seriesAt ? a.order - b.order : a.seriesAt < b.seriesAt ? -1 : 1) : a.authorAt < b.authorAt ? -1 : 1))
      .map((entry) => entry.item)
  }

  /** Legacy `LibraryItem.getCoverPath`: the book's or podcast's `coverPath`; null for an unknown item. */
  async getCoverPath(libraryItemId: string): Promise<string | null> {
    const item = (await this.db.select({ mediaType: libraryItems.mediaType, mediaId: libraryItems.mediaId }).from(libraryItems).where(eq(libraryItems.id, libraryItemId)).limit(1))[0]
    if (!item) {
      logger.warn(`[LibraryItem] getCoverPath: Library item "${libraryItemId}" does not exist`)
      return null
    }
    const table = item.mediaType === 'podcast' ? podcasts : books
    return (await this.db.select({ coverPath: table.coverPath }).from(table).where(eq(table.id, item.mediaId!)).limit(1))[0]?.coverPath ?? null
  }

  /**
   * Legacy `LibraryItem.saveMetadataFile`: writes `metadata.json` into the item folder (`storeMetadataWithItem`, folders only) or
   * `${METADATA_PATH}/items/<id>/`, 2-space JSON like legacy. In the item folder the `libraryFiles` entry is added or refreshed on
   * `item` itself and saved with the folder's mtime, ctime and total size. Resolves false when the write or the save fails.
   */
  async saveMetadataFile(item: LibraryItemExpanded): Promise<boolean> {
    const { storeMetadataWithItem, metadataFileFormat } = this.settings.serverSettings
    let metadataPath = join(this.config.metadataPath, 'items', item.id)
    const storeWithItem = storeMetadataWithItem && !item.isFile
    if (storeWithItem) metadataPath = item.path!
    else await mkdir(metadataPath, { recursive: true })
    const metadataFilePath = join(metadataPath, `metadata.${metadataFileFormat}`)

    try {
      await writeFile(metadataFilePath, JSON.stringify(metadataJson(item), null, 2))
      if (storeWithItem) await this.syncMetadataLibraryFile(item, metadataFilePath)
      logger.debug(`[LibraryItem] Saved metadata for "${item.media.title}" file to "${metadataFilePath}"`)
      return true
    } catch (error) {
      logger.error(`Failed to save json file at "${metadataFilePath}"`, error)
      return false
    }
  }

  /** The `.then` of legacy `saveMetadataFile` for a file stored with the item. */
  private async syncMetadataLibraryFile(item: LibraryItemExpanded, metadataFilePath: string): Promise<void> {
    const libraryFiles = (item.libraryFiles ??= [])
    const existing = libraryFiles.find((lf) => lf.metadata.path === metadataFilePath)
    const fileStat = await statWithIno(metadataFilePath)
    if (!existing) {
      if (!fileStat) throw new Error(`Cannot stat "${metadataFilePath}"`)
      const now = Date.now()
      // Legacy pushes `new LibraryFile().toJSON()`: `isSupplementary` null and `fileType` included.
      libraryFiles.push({
        ino: fileStat.ino,
        metadata: fileMetadataToJSON({ filename: 'metadata.json', ext: '.json', path: metadataFilePath, relPath: 'metadata.json', size: fileStat.size, mtimeMs: fileStat.mtimeMs, ctimeMs: fileStat.ctimeMs, birthtimeMs: fileStat.birthtimeMs }),
        isSupplementary: null,
        addedAt: now,
        updatedAt: now,
        fileType: getLibraryFileType('.json')
      })
    } else if (fileStat) {
      Object.assign(existing.metadata, { mtimeMs: fileStat.mtimeMs, ctimeMs: fileStat.ctimeMs, size: fileStat.size })
      existing.ino = fileStat.ino
    }
    const dirStat = await statWithIno(item.path!)
    if (!dirStat) return
    const next = {
      mtime: new Date(dirStat.mtimeMs),
      ctime: new Date(dirStat.ctimeMs),
      size: libraryFiles.reduce((total: number, lf: LibraryFileObject) => total + (!isNaN(lf.metadata.size) ? Number(lf.metadata.size) : 0), 0)
    }
    // Legacy's `this.save()` persists only the fields Sequelize sees as changed: `libraryFiles` was mutated in place (no `changed('libraryFiles', true)`),
    // so it is not saved, and `updatedAt` moves only when mtime, ctime or size changed (porting/items.md).
    const changes: Partial<typeof next> = {}
    if (item.mtime?.valueOf() !== next.mtime.valueOf()) changes.mtime = next.mtime
    if (item.ctime?.valueOf() !== next.ctime.valueOf()) changes.ctime = next.ctime
    if (item.size !== next.size) changes.size = next.size
    Object.assign(item, next)
    if (!Object.keys(changes).length) return
    item.updatedAt = new Date()
    await this.db.update(libraryItems).set({ ...changes, updatedAt: item.updatedAt }).where(eq(libraryItems.id, item.id))
  }
}

/**
 * The book (authors, series) or podcast (episodes) of each item; an item without its media row is absent from the result.
 * Also the media half of the filtered item queries (`services/queries/`), which select the item rows themselves.
 */
export async function loadMedia(db: Db, items: LibraryItemRow[]): Promise<Map<string, LoadedMedia>> {
  const bookItems = items.filter((i) => i.mediaType === 'book' && i.mediaId)
  const podcastItems = items.filter((i) => i.mediaType === 'podcast' && i.mediaId)
  const result = new Map<string, LoadedMedia>()

  const bookIds = bookItems.map((i) => i.mediaId!)
  const bookRows = new Map<string, BookRow>()
  const authorLinks = new Map<string, Array<{ author: AuthorRow; linkedAt: number }>>()
  const seriesLinks = new Map<string, Array<{ series: SeriesRow & { bookSeries: BookSeriesRow }; linkedAt: number }>>()
  for (const ids of chunks(bookIds)) {
    for (const row of await db.select().from(books).where(inArray(books.id, ids))) bookRows.set(row.id, row)
    // ORDER BY bookAuthors.createdAt / bookSeries.createdAt as legacy; equal link times fall back to link insertion order.
    const aLinks = await db.select({ bookId: bookAuthors.bookId, author: authors, linkedAt: bookAuthors.createdAt }).from(bookAuthors).innerJoin(authors, eq(bookAuthors.authorId, authors.id)).where(inArray(bookAuthors.bookId, ids)).orderBy(bookAuthors.createdAt, rowidOf(bookAuthors))
    for (const { bookId, author, linkedAt } of aLinks) push(authorLinks, bookId!, { author, linkedAt: linkedAt.valueOf() })
    const sLinks = await db.select({ bookId: bookSeries.bookId, series, bookSeries, linkedAt: bookSeries.createdAt }).from(bookSeries).innerJoin(series, eq(bookSeries.seriesId, series.id)).where(inArray(bookSeries.bookId, ids)).orderBy(bookSeries.createdAt, rowidOf(bookSeries))
    for (const { bookId, series: s, bookSeries: link, linkedAt } of sLinks) push(seriesLinks, bookId!, { series: { ...s, bookSeries: link }, linkedAt: linkedAt.valueOf() })
  }
  for (const item of bookItems) {
    const book = bookRows.get(item.mediaId!)
    if (!book) continue
    const a = authorLinks.get(book.id) ?? []
    const s = seriesLinks.get(book.id) ?? []
    result.set(item.id, { media: { ...book, authors: a.map((l) => l.author), series: s.map((l) => l.series) }, firstAuthorLink: a[0]?.linkedAt ?? -Infinity, firstSeriesLink: s[0]?.linkedAt ?? -Infinity })
  }

  const podcastRows = new Map<string, PodcastRow>()
  const episodes = new Map<string, PodcastEpisodeRow[]>()
  for (const ids of chunks(podcastItems.map((i) => i.mediaId!))) {
    for (const row of await db.select().from(podcasts).where(inArray(podcasts.id, ids))) podcastRows.set(row.id, row)
    for (const episode of await db.select().from(podcastEpisodes).where(inArray(podcastEpisodes.podcastId, ids)).orderBy(rowidOf(podcastEpisodes))) push(episodes, episode.podcastId!, episode)
  }
  for (const item of podcastItems) {
    const podcast = podcastRows.get(item.mediaId!)
    if (podcast) result.set(item.id, { media: { ...podcast, podcastEpisodes: episodes.get(podcast.id) ?? [] }, firstAuthorLink: -Infinity, firstSeriesLink: -Infinity })
  }
  return result
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key)
  if (list) list.push(value)
  else map.set(key, [value])
}

/** Legacy `fileUtils.getFileTimestampsWithIno`: false-y on a failed stat (logged), numbers for sizes and times, `ino` as a string. */
async function statWithIno(path: string) {
  try {
    const s = await stat(path, { bigint: true })
    return { size: Number(s.size), mtimeMs: Number(s.mtimeMs), ctimeMs: Number(s.ctimeMs), birthtimeMs: Number(s.birthtimeMs), ino: String(s.ino) }
  } catch (error) {
    logger.error(`[fileUtils] Failed to getFileTimestampsWithIno for path "${path}"`, error)
    return null
  }
}

/** The JSON legacy `saveMetadataFile` writes (`undefined` keys, such as a podcast's `asin`, vanish in `JSON.stringify`). */
function metadataJson(item: LibraryItemExpanded) {
  const media = item.media
  if (isPodcastMedia(media)) {
    return {
      tags: media.tags || [],
      title: media.title,
      author: media.author,
      description: media.description,
      releaseDate: media.releaseDate,
      genres: media.genres || [],
      feedURL: media.feedURL,
      imageURL: media.imageURL,
      itunesPageURL: media.itunesPageURL,
      itunesId: media.itunesId,
      itunesArtistId: media.itunesArtistId,
      language: media.language,
      explicit: !!media.explicit,
      podcastType: media.podcastType
    }
  }
  return {
    tags: media.tags || [],
    chapters: media.chapters?.map((c) => ({ ...c })) || [],
    title: media.title,
    subtitle: media.subtitle,
    authors: media.authors.map((a) => a.name),
    narrators: media.narrators,
    series: media.series.map((se) => {
      const sequence = se.bookSeries?.sequence || ''
      return sequence ? `${se.name} #${sequence}` : se.name
    }),
    genres: media.genres || [],
    publishedYear: media.publishedYear,
    publishedDate: media.publishedDate,
    publisher: media.publisher,
    description: media.description,
    isbn: media.isbn,
    asin: media.asin,
    language: media.language,
    explicit: !!media.explicit,
    abridged: !!media.abridged
  }
}
