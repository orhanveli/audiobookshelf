// Legacy scanner/BookScanner.js: adds a book found on disk, and updates one that changed. `getBookMetadataFromScanData` is in book-metadata.ts.
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { and, eq } from 'drizzle-orm'
import type { AudioFileObject, EBookFileObject, LibrarySettings } from '../db/json-types'
import { bookAuthors, books, bookSeries, libraryItems, type BookRow, type LibraryItemRow } from '../db/schema'
import { areEquivalent } from '../lib/equivalence'
import { pathExists } from '../lib/legacy-utils'
import { LogLevel } from '../lib/logger'
import { nameToLastFirst } from '../lib/parse-full-name'
import { getTitleIgnorePrefix } from '../lib/sorting'
import { audioFileToJSON, ebookFileToJSON, getLibraryFileType } from '../serializers/files'
import type { BookExpanded, LibraryItemExpanded } from '../services/library-items'
import { announceAdded, checkAuthorsRemovedFromBooks, checkSeriesRemovedFromBooks, emitAuthorsNumBooksUpdated, insertLinks, resolveAuthors, resolveSeries, type AddedRows, type AuthorLink, type SeriesLink } from './authors-series'
import { getBookMetadataFromScanData } from './book-metadata'
import type { ScanContext } from './context'
import { saveEbookCoverArt, saveEmbeddedCoverArt } from './covers'
import { libraryFileFromPath } from './file-objects'
import { getFileTimestampsWithIno } from './file-utils'
import type { LibraryItemScanData } from './library-item-scan-data'
import { cutText } from './log-text'
import { parse as parseEbookMetadata, type EbookScanData } from './parsers/ebook'
import type { ScanLog } from './scan-log'

export interface RescanResult {
  libraryItem: LibraryItemExpanded
  wasUpdated: boolean
}

/** The parts of a library item that writing its metadata.json reads and changes. */
type ItemFiles = Pick<LibraryItemRow, 'id' | 'path' | 'isFile' | 'libraryFiles' | 'mtime' | 'ctime' | 'size'>
/** What metadata.json holds. A new book has no value where a stored one has null. */
type BookMetadataValues = Partial<BookRow> & { authors: Array<{ name: string | null }>; series: Array<{ name: string | null; sequence: string | null }> }

const isEbook = (ext: string): boolean => getLibraryFileType(ext) === 'ebook'
const totalDuration = (audioFiles: AudioFileObject[]): number => audioFiles.reduce((total, { duration }) => total + (isNaN(duration) ? 0 : Number(duration)), 0)
const sameValues = (a: string[], b: string[]): boolean => a.every((value) => b.includes(value)) && b.every((value) => a.includes(value))
const withSequence = (sequence: string | null): string => (sequence ? ` with sequence "${sequence}"` : '')
/** Metadata holds text from files of any size. */
const debug = (log: ScanLog, text: string): void => log.addLog(LogLevel.DEBUG, cutText(text))

/** Legacy `AudioFile.updateFromScan`, as JSON: the scanned values, but the times it was added and updated and `manuallyVerified` stay. */
export function updateAudioFileFromScan(existing: AudioFileObject, scanned: AudioFileObject): AudioFileObject {
  const { addedAt, updatedAt, manuallyVerified } = existing
  // Only keys the stored entry has.
  const metadata = Object.fromEntries(Object.entries(scanned.metadata).filter(([key]) => existing.metadata[key as keyof AudioFileObject['metadata']] !== undefined))
  // As legacy, only the scanned tags are compared: a tag removed from the file stays when no other tag changed.
  const sameTags = Object.entries(scanned.metaTags).every(([tag, value]) => existing.metaTags?.[tag] === value)
  return audioFileToJSON({ ...scanned, addedAt, updatedAt, manuallyVerified, metadata: { ...existing.metadata, ...metadata }, metaTags: sameTags ? existing.metaTags : scanned.metaTags })
}

export class BookScanner {
  constructor(private readonly sc: ScanContext) {}

  /**
   * Updates the book of `existing`, on which the caller ran `data.checkLibraryItemData`. Those changes are saved here, with the book's, in
   * one transaction: the caller must not save the row before. When this rejects before the commit, the database is as it was; an error after
   * it (an event, the reload of an item deleted meanwhile) rejects with the changes saved. In both cases `existing` is not to be used.
   */
  async rescanExistingBookLibraryItem(existing: LibraryItemRow, data: LibraryItemScanData, librarySettings: LibrarySettings, log: ScanLog): Promise<RescanResult> {
    const { ctx } = this.sc
    const book = (await this.loadItem(existing.id)).media as BookExpanded
    const changes: Partial<BookRow> = {}
    const set = <Key extends keyof BookRow>(key: Key, value: BookRow[Key]) => {
      changes[key] = value
      ;(book as BookRow)[key] = value
    }

    if (data.hasAudioFileChanges || data.audioLibraryFiles.length !== (book.audioFiles ?? []).length) {
      const audioFiles = await this.updateAudioFiles(existing, book, data, log)
      set('audioFiles', audioFiles)
      set('duration', totalDuration(audioFiles))
    }
    await this.updateCoverFromImages(book, data, set, log)
    this.updateEbookFile(book, data, librarySettings, set, log)

    const ebookScanData = await parseEbookMetadata(book.ebookFile, ctx.config.metadataPath)
    const bookMetadata = await getBookMetadataFromScanData(this.sc, book.audioFiles ?? [], ebookScanData, data, log, librarySettings, existing.id)
    const { title, authors: authorNames, series: seriesList, narrators, genres, tags, chapters, coverPath, ...values } = bookMetadata

    for (const [key, value] of Object.entries({ title, ...values }) as Array<[keyof BookRow, never]>) {
      if (value === undefined || value === book[key]) continue
      debug(log, `Updating book ${key} "${book[key]}" => "${value}" for book "${title}"`)
      set(key, value)
    }
    for (const [key, list] of [['narrators', narrators], ['genres', genres], ['tags', tags]] as const) {
      const current = book[key] || []
      if (!list.length || sameValues(list, current)) continue
      debug(log, `Updating book ${key} "${current.join(',')}" => "${list.join(',')}" for book "${title}"`)
      set(key, list)
    }

    // An empty list means no source had any: what the book has stays.
    const sameName = authorNames.filter((name) => book.authors.some((author) => author.name === name))
    const otherAuthors = await resolveAuthors(ctx, data.libraryId, authorNames.filter((name) => !sameName.includes(name)))
    const sameSeries = seriesList.filter(({ name }) => book.series.some((series) => series.name === name))
    const otherSeries = await resolveSeries(ctx, data.libraryId, seriesList.filter((series) => !sameSeries.includes(series)))
    // One found under its name in another case can be on the book already: it stays.
    const isOn = (current: Array<{ id: string }>, { id }: { id: string }) => current.some((row) => row.id === id)
    const removedAuthors = authorNames.length ? book.authors.filter((author) => !sameName.includes(author.name!) && !isOn(otherAuthors, author)) : []
    const removedSeries = seriesList.length ? book.series.filter((series) => !sameSeries.some(({ name }) => name === series.name) && !isOn(otherSeries, series)) : []
    const now = Date.now()
    const authorLinks: AuthorLink[] = otherAuthors.filter((link) => !isOn(book.authors, link)).map((link, i) => ({ ...link, createdAt: new Date(now + i) }))
    const seriesLinks: SeriesLink[] = otherSeries.filter((link) => !isOn(book.series, link)).map((link, i) => ({ ...link, createdAt: new Date(now + i) }))
    for (const { name, isNew } of authorLinks) debug(log, `Updating book "${title}" added ${isNew ? 'new ' : ''}author "${name}"`)
    for (const { name } of removedAuthors) debug(log, `Updating book "${title}" removed author "${name}"`)
    for (const { name, isNew, sequence } of seriesLinks) debug(log, `Updating book "${title}" added ${isNew ? 'new ' : ''}series "${name}"${withSequence(sequence)}`)
    const newSequences: Array<{ id: string; sequence: string }> = []
    // The exact name counts before one in another case.
    for (const { name, sequence } of [...sameSeries, ...otherSeries.filter((series) => !sameSeries.some(({ name }) => name === series.name))]) {
      const link = book.series.find((series) => series.name === name)?.bookSeries
      if (!link || !sequence || link.sequence === sequence) continue
      debug(log, `Updating book "${title}" series "${name}" sequence "${link.sequence || ''}" => "${sequence}"`)
      link.sequence = sequence
      newSequences.push({ id: link.id, sequence })
    }
    for (const { name } of removedSeries) debug(log, `Updating book "${title}" removed series "${name}"`)

    if (chapters.length && !areEquivalent(book.chapters, chapters)) {
      debug(log, `Updating book chapters for book "${title}"`)
      set('chapters', chapters)
    }
    if (coverPath && coverPath !== book.coverPath && !(book.coverPath && (await pathExists(book.coverPath)))) {
      debug(log, `Updating book cover "${book.coverPath || 'unset'}" => "${coverPath}" for book "${title}"${book.coverPath ? ' - original cover path does not exist' : ''}`)
      set('coverPath', coverPath)
    }

    const authors = [...book.authors.filter((author) => !removedAuthors.includes(author)), ...authorLinks]
    const series = [...book.series.filter((s) => !removedSeries.includes(s)).map((s) => ({ name: s.name, sequence: s.bookSeries.sequence })), ...seriesLinks]
    let savedCover: string | null = null
    let added: AddedRows
    let itemUpdated = false
    try {
      if (!book.coverPath) {
        savedCover = await this.findCover(existing, book.audioFiles ?? [], ebookScanData, book.title!, authors.map((author) => author.name), log, (path, source) => `Updating book "${title}" extracted embedded cover art from ${source} file to path "${path}"`)
        if (savedCover) set('coverPath', savedCover)
      }

      if (Object.keys(changes).length) {
        await this.saveMetadataFile(existing, { ...book, authors, series }, log)
        itemUpdated = ctx.settings.serverSettings.storeMetadataWithItem && !existing.isFile
      }
      if (this.updateIsMissing(existing, book, title, log)) itemUpdated = true
      if (this.updateIsSupplementary(existing, book)) itemUpdated = true

      const updatedAt = new Date()
      added = ctx.db.transaction(
        (tx) => {
          if (Object.keys(changes).length) tx.update(books).set({ ...changes, updatedAt }).where(eq(books.id, book.id)).run()
          const added = insertLinks(tx, ctx, data.libraryId, book.id, authorLinks, seriesLinks)
          for (const author of removedAuthors) tx.delete(bookAuthors).where(and(eq(bookAuthors.bookId, book.id), eq(bookAuthors.authorId, author.id))).run()
          for (const { id, sequence } of newSequences) tx.update(bookSeries).set({ sequence }).where(eq(bookSeries.id, id)).run()
          for (const { bookSeries: link } of removedSeries) tx.delete(bookSeries).where(eq(bookSeries.id, link.id)).run()
          if (itemUpdated || data.hasChanges) {
            // Not the whole row: triggers have set its title and author names above.
            const { ino, path, relPath, isFile, libraryFolderId, libraryFiles, isMissing, mtime, ctime, birthtime, size, lastScan, lastScanVersion } = existing
            tx.update(libraryItems).set({ ino, path, relPath, isFile, libraryFolderId, libraryFiles, isMissing, mtime, ctime, birthtime, size, lastScan, lastScanVersion, updatedAt }).where(eq(libraryItems.id, existing.id)).run()
          }
          return added
        },
        { behavior: 'immediate' }
      )
    } catch (error) {
      // The next scan extracts a cover only when there is none.
      if (savedCover) await rm(savedCover, { force: true }).catch(() => {})
      throw error
    }

    announceAdded(ctx, data.libraryId, added, log)
    for (const { id } of removedAuthors) log.authorsNumBooksChangedIds.add(id)
    log.authorsRemovedFromBooks.push(...removedAuthors.map(({ id }) => id))
    log.seriesRemovedFromBooks.push(...removedSeries.map(({ id }) => id))
    const linksChanged = [authorLinks, removedAuthors, seriesLinks, newSequences, removedSeries].some((list) => list.length > 0)
    return { libraryItem: await this.loadItem(existing.id), wasUpdated: Object.keys(changes).length > 0 || itemUpdated || linksChanged }
  }

  /** Null (logged) when the folder holds no usable audio file and no ebook. When this rejects before the commit, nothing was added; after it, the item is saved. */
  async scanNewBookLibraryItem(data: LibraryItemScanData, librarySettings: LibrarySettings, log: ScanLog): Promise<LibraryItemExpanded | null> {
    const { ctx } = this.sc
    const audioFiles = this.sc.audioFiles.runSmartTrackOrder(data.relPath, await this.sc.audioFiles.executeMediaFileScans(data.mediaType, data, data.audioLibraryFiles))
    const ebookFile = librarySettings.audiobooksOnly ? null : this.pickEbookFile(data)
    if (!ebookFile && !audioFiles.length) {
      log.addLog(LogLevel.WARN, `Library item at path "${data.relPath}" has no audio files and no ebook file - ignoring`)
      return null
    }

    const ebookScanData = await parseEbookMetadata(ebookFile, ctx.config.metadataPath)
    const bookMetadata = await getBookMetadataFromScanData(this.sc, audioFiles, ebookScanData, data, log, librarySettings)
    const { authors: authorNames, series: seriesList, ...bookValues } = bookMetadata
    const { title } = bookMetadata
    const book = { ...bookValues, explicit: !!bookMetadata.explicit, abridged: !!bookMetadata.abridged, audioFiles, ebookFile, duration: totalDuration(audioFiles) }

    // As legacy: links to new authors are dated from here, links to existing ones when they are saved, so new authors come first.
    const foundAt = Date.now()
    const authors = await resolveAuthors(ctx, data.libraryId, authorNames)
    const series = await resolveSeries(ctx, data.libraryId, seriesList)

    const id = crypto.randomUUID()
    const libraryItem = { ...data.libraryItemObject, id }
    for (const file of libraryItem.libraryFiles) if (isEbook(file.metadata.ext)) file.isSupplementary = file.ino !== ebookFile?.ino

    let savedCover: string | null = null
    let added: AddedRows
    try {
      if (!book.coverPath) {
        savedCover = await this.findCover(libraryItem, audioFiles, ebookScanData, title, authorNames, log, (path, source) => `Extracted embedded cover from ${source} file at "${path}" for book "${title}"`)
        book.coverPath = savedCover
      }
      const byLinkTime = [...authors.filter((author) => author.isNew), ...authors.filter((author) => !author.isNew)]
      await this.saveMetadataFile(libraryItem, { ...book, authors: byLinkTime, series }, log)

      const bookId = crypto.randomUUID()
      const now = new Date()
      const savedAt = Math.max(now.valueOf(), foundAt + authors.length)
      const authorLinks = authors.map((author, i) => ({ ...author, createdAt: new Date((author.isNew ? foundAt : savedAt) + i) }))
      const seriesLinks = series.map((link, i) => ({ ...link, createdAt: new Date(now.valueOf() + i) }))
      added = ctx.db.transaction(
        (tx) => {
          tx.insert(books).values({ ...book, id: bookId, createdAt: now, updatedAt: now }).run()
          const added = insertLinks(tx, ctx, data.libraryId, bookId, authorLinks, seriesLinks)
          tx.insert(libraryItems)
            .values({
              ...libraryItem,
              mediaId: bookId,
              isMissing: false,
              isInvalid: false,
              extraData: {},
              title,
              titleIgnorePrefix: getTitleIgnorePrefix(title, ctx.settings.serverSettings.sortingPrefixes),
              authorNamesFirstLast: authors.map(({ name }) => name).join(', '),
              authorNamesLastFirst: authors.map(({ name }) => nameToLastFirst(name)).join(', '),
              createdAt: now,
              updatedAt: now
            })
            .run()
          return added
        },
        { behavior: 'immediate' }
      )
    } catch (error) {
      if (savedCover) await rm(savedCover, { force: true }).catch(() => {})
      // The next scan takes another id.
      await rm(join(ctx.config.metadataPath, 'items', id), { recursive: true, force: true }).catch(() => {})
      throw error
    }

    announceAdded(ctx, data.libraryId, added, log)
    const { filterData } = ctx
    filterData.addNarratorsToFilterData(data.libraryId, book.narrators)
    filterData.addGenresToFilterData(data.libraryId, book.genres)
    filterData.addTagsToFilterData(data.libraryId, book.tags)
    filterData.addPublisherToFilterData(data.libraryId, book.publisher)
    filterData.addLanguageToFilterData(data.libraryId, book.language)
    if (book.publishedYear) filterData.addPublishedDecadeToFilterData(data.libraryId, `${Math.floor(Number(book.publishedYear) / 10) * 10}`)
    return this.loadItem(id)
  }

  emitAuthorsNumBooksUpdated(libraryId: string, log: ScanLog): Promise<void> {
    return emitAuthorsNumBooksUpdated(this.sc.ctx, libraryId, log)
  }

  checkAuthorsRemovedFromBooks(libraryId: string, log: ScanLog): Promise<void> {
    return checkAuthorsRemovedFromBooks(this.sc.ctx, libraryId, log)
  }

  checkSeriesRemovedFromBooks(libraryId: string, log: ScanLog): Promise<void> {
    return checkSeriesRemovedFromBooks(this.sc.ctx, libraryId, log)
  }

  private async loadItem(id: string): Promise<LibraryItemExpanded> {
    const item = await this.sc.ctx.libraryItems.getExpandedById(id)
    if (!item) throw new Error(`Library item "${id}" was deleted while it was scanned`)
    return item
  }

  /** The book's audio files after removals, changes and additions on disk, in track order. */
  private async updateAudioFiles(existing: LibraryItemRow, book: BookExpanded, data: LibraryItemScanData, log: ScanLog): Promise<AudioFileObject[]> {
    const scan = (files: LibraryItemScanData['libraryFiles']) => this.sc.audioFiles.executeMediaFileScans('book', data, files)
    let audioFiles = (book.audioFiles ?? []).filter((audioFile) => !data.checkAudioFileRemoved(audioFile))

    let modified = await scan(data.audioLibraryFilesModified.map((file) => file.new))
    audioFiles = audioFiles.map((audioFile) => {
      const match = modified.find((file) => file.metadata.path === audioFile.metadata.path) ?? modified.find((file) => file.ino === audioFile.ino)
      if (!match) return audioFile
      modified = modified.filter((file) => file !== match)
      return updateAudioFileFromScan(audioFile, match)
    })
    // Those left were not on the book.
    audioFiles.push(...modified, ...(await scan(data.audioLibraryFilesAdded)))

    const unset = data.audioLibraryFiles.filter((file) => !audioFiles.some((audioFile) => audioFile.ino === file.ino))
    for (const file of unset) debug(log, `Existing audio library file "${file.metadata.relPath}" was not set on book "${book.title}" so setting it now`)
    audioFiles.push(...(await scan(unset)))
    return this.sc.audioFiles.runSmartTrackOrder(existing.relPath!, audioFiles)
  }

  /** Follows a cover image that was removed or renamed, and picks one when the book has none: one named "cover", else the first. */
  private async updateCoverFromImages(book: BookExpanded, data: LibraryItemScanData, set: (key: 'coverPath', value: string | null) => void, log: ScanLog): Promise<void> {
    if (book.coverPath && data.imageLibraryFilesRemoved.some((file) => file.metadata.path === book.coverPath) && !(await pathExists(book.coverPath))) set('coverPath', null)

    const renamed = book.coverPath && data.imageLibraryFilesModified.find((file) => file.old.metadata.path === book.coverPath)?.new.metadata.path
    if (renamed && renamed !== book.coverPath) {
      debug(log, `Updating book cover "${book.coverPath}" => "${renamed}" for book "${book.title}"`)
      set('coverPath', renamed)
    }

    const images = data.imageLibraryFiles.map((file) => file.metadata.path)
    if (!book.coverPath && images.length) set('coverPath', images.find((path) => /\/cover\.[^./]*$/.test(path)) ?? images[0]!)
  }

  private updateEbookFile(book: BookExpanded, data: LibraryItemScanData, { audiobooksOnly }: LibrarySettings, set: (key: 'ebookFile', value: EBookFileObject | null) => void, log: ScanLog): void {
    if (book.ebookFile && (audiobooksOnly || data.checkEbookFileRemoved(book.ebookFile))) set('ebookFile', null)

    const oldPath = book.ebookFile?.metadata.path
    const modified = oldPath && data.ebookLibraryFilesModified.find((file) => file.old.metadata.path === oldPath)?.new
    if (modified) {
      debug(log, `Updating book ebook file "${oldPath}" => "${modified.metadata.path}" for book "${book.title}"`)
      set('ebookFile', ebookFileToJSON({ ...modified, ebookFormat: '' })) // the format is taken from the extension
    }

    const found = !book.ebookFile && !audiobooksOnly && this.pickEbookFile(data)
    if (found) set('ebookFile', found)
  }

  /** The first epub, else the first ebook. As legacy, a library file plus its format. */
  private pickEbookFile(data: LibraryItemScanData): EBookFileObject | null {
    const formatOf = (ext: string) => ext.slice(1).toLowerCase()
    const files = data.ebookLibraryFiles
    const file = files.find(({ metadata }) => formatOf(metadata.ext) === 'epub') ?? files[0]
    return file ? { ...file, ebookFormat: formatOf(file.metadata.ext) } : null
  }

  private updateIsMissing(existing: LibraryItemRow, book: BookExpanded, title: string, log: ScanLog): boolean {
    const isMissing = !book.audioFiles?.length && !book.ebookFile
    if (isMissing === !!existing.isMissing) return false
    log.addLog(LogLevel.INFO, cutText(isMissing ? `Book "${title}" has no audio files and no ebook file. Setting library item as missing` : `Book "${title}" was missing but now has media files. Setting library item as NOT missing`))
    existing.isMissing = isMissing
    return true
  }

  /** Every ebook file but the book's own is supplementary. */
  private updateIsSupplementary(existing: LibraryItemRow, book: BookExpanded): boolean {
    let updated = false
    for (const file of existing.libraryFiles ?? []) {
      if (!isEbook(file.metadata.ext)) continue
      const isSupplementary = file.ino !== book.ebookFile?.ino
      if (file.isSupplementary === isSupplementary) continue
      file.isSupplementary = isSupplementary
      updated = true
    }
    return updated
  }

  /** Saves the cover inside an audio file or the ebook, else searches for one when the server setting is on. */
  private async findCover(item: Pick<LibraryItemRow, 'id' | 'path' | 'isFile'>, audioFiles: AudioFileObject[], ebookScanData: EbookScanData | null, title: string, authorNames: Array<string | null>, log: ScanLog, extracted: (path: string, source: 'audio' | 'ebook') => string): Promise<string | null> {
    const { settings, deps } = this.sc.ctx
    const folder = item.isFile ? null : item.path
    const embedded = await saveEmbeddedCoverArt(this.sc, audioFiles, item.id, folder)
    const cover = embedded ?? (await saveEbookCoverArt(this.sc, ebookScanData, item.id, folder))
    if (cover) {
      debug(log, extracted(cover, embedded ? 'audio' : 'ebook'))
      return cover
    }
    const { scannerFindCovers, scannerCoverProvider } = settings.serverSettings
    if (!scannerFindCovers) return null

    const { metadata, items } = deps().areas
    const results = await metadata.bookFinder.findCovers(scannerCoverProvider, title, authorNames.filter(Boolean).join(', '), { titleDistance: 2, authorDistance: 2 })
    if (results.length) debug(log, `Found best cover for "${title}"`)
    for (const [i, url] of results.slice(0, 2).entries()) {
      const result = await items.covers.downloadCoverFromUrlNew(url, item.id, folder)
      if ('cover' in result) return result.cover
      log.addLog(LogLevel.ERROR, `Failed to download cover from url "${url}" | Attempt ${i + 1}`, result.error)
    }
    return null
  }

  /**
   * Writes metadata.json into the item folder (`storeMetadataWithItem`, folders only) or the metadata folder. In the item folder it is added
   * to, or refreshed in, `item.libraryFiles`, with the folder's times and the new size; the caller saves them. A failure is only logged.
   */
  private async saveMetadataFile(item: ItemFiles, book: BookMetadataValues, log: ScanLog): Promise<void> {
    const { config, settings } = this.sc.ctx
    const { storeMetadataWithItem, metadataFileFormat } = settings.serverSettings
    const storeWithItem = storeMetadataWithItem && !item.isFile
    const dir = storeWithItem ? item.path! : join(config.metadataPath, 'items', item.id)
    if (!storeWithItem) await mkdir(dir, { recursive: true })
    const metadataFilePath = join(dir, `metadata.${metadataFileFormat}`)

    // The keys abmetadata.ts reads.
    const json = {
      tags: book.tags || [],
      chapters: book.chapters || [],
      title: book.title,
      subtitle: book.subtitle ?? null,
      authors: book.authors.map((author) => author.name),
      narrators: book.narrators,
      series: book.series.map(({ name, sequence }) => (sequence ? `${name} #${sequence}` : name)),
      genres: book.genres || [],
      publishedYear: book.publishedYear ?? null,
      publishedDate: book.publishedDate ?? null,
      publisher: book.publisher ?? null,
      description: book.description ?? null,
      isbn: book.isbn ?? null,
      asin: book.asin ?? null,
      language: book.language ?? null,
      explicit: !!book.explicit,
      abridged: !!book.abridged
    }
    try {
      await writeFile(metadataFilePath, JSON.stringify(json, null, 2))
      if (storeWithItem) {
        const libraryFiles = (item.libraryFiles ??= [])
        const existing = libraryFiles.find((file) => file.metadata.path === metadataFilePath)
        if (existing) {
          const stats = await getFileTimestampsWithIno(metadataFilePath)
          if (stats) {
            const { mtimeMs, ctimeMs, size, ino } = stats
            Object.assign(existing.metadata, { mtimeMs, ctimeMs, size })
            existing.ino = ino
          }
        } else libraryFiles.push(await libraryFileFromPath(metadataFilePath, 'metadata.json'))

        const folder = await getFileTimestampsWithIno(item.path!)
        if (folder) {
          item.mtime = new Date(folder.mtimeMs)
          item.ctime = new Date(folder.ctimeMs)
          item.size = libraryFiles.reduce((size, file) => size + (isNaN(file.metadata.size) ? 0 : Number(file.metadata.size)), 0)
        }
      }
      log.addLog(LogLevel.DEBUG, `Success saving abmetadata to "${metadataFilePath}"`)
    } catch (error) {
      log.addLog(LogLevel.ERROR, `Failed to save json file at "${metadataFilePath}"`, error)
    }
  }
}
