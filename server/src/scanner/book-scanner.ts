// Legacy scanner/BookScanner.js: adds a book found on disk, and updates one that changed. `getBookMetadataFromScanData` is in book-metadata.ts.
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { and, eq } from 'drizzle-orm'
import type { AudioFileObject, EBookFileObject, LibraryFileObject, LibrarySettings } from '../db/json-types'
import { bookAuthors, books, bookSeries, libraryItems, type BookRow, type LibraryItemRow } from '../db/schema'
import { areEquivalent } from '../lib/equivalence'
import { pathExists } from '../lib/legacy-utils'
import { LogLevel } from '../lib/logger'
import { nameToLastFirst } from '../lib/parse-full-name'
import { getTitleIgnorePrefix } from '../lib/sorting'
import { bookIncludedAudioFiles } from '../serializers/book'
import { audioFileToJSON, ebookFileToJSON, fileMetadataToJSON, getLibraryFileType } from '../serializers/files'
import type { BookExpanded, LibraryItemExpanded } from '../services/library-items'
import { announceAdded, checkAuthorsRemovedFromBooks, checkSeriesRemovedFromBooks, emitAuthorsNumBooksUpdated, insertLinks, resolveAuthors, resolveSeries, type AddedRows, type AuthorLink, type SeriesLink } from './authors-series'
import { getBookMetadataFromScanData } from './book-metadata'
import type { ScanContext } from './context'
import { saveEbookCoverArt, saveEmbeddedCoverArt, updateCoverFromImages } from './covers'
import { debug, loadItem, sameValues, saveMetadataFile, scannedColumns, type RescanResult } from './item-updates'
import { hasSameContent, isAt, type LibraryItemScanData } from './library-item-scan-data'
import { cutText } from './log-text'
import { parse as parseEbookMetadata, type EbookScanData } from './parsers/ebook'
import type { ScanLog } from './scan-log'

/** What metadata.json holds. A new book has no value where a stored one has null. */
type BookMetadataValues = Partial<BookRow> & { authors: Array<{ name: string | null }>; series: Array<{ name: string | null; sequence: string | null }> }

const isEbook = (ext: string): boolean => getLibraryFileType(ext) === 'ebook'
/** Of the enabled tracks, as they are played. */
const totalDuration = (audioFiles: AudioFileObject[]): number => bookIncludedAudioFiles({ audioFiles }).reduce((total, { duration }) => total + (isNaN(duration) ? 0 : Number(duration)), 0)
const withSequence = (sequence: string | null): string => (sequence ? ` with sequence "${sequence}"` : '')

/** Legacy `AudioFile.updateFromScan`, as JSON: the scanned values, but the times it was added and updated and `manuallyVerified` stay. */
export function updateAudioFileFromScan(existing: AudioFileObject, scanned: AudioFileObject): AudioFileObject {
  const { addedAt, updatedAt, manuallyVerified } = existing
  // Only keys the stored entry has.
  const metadata = Object.fromEntries(Object.entries(scanned.metadata).filter(([key]) => existing.metadata[key as keyof AudioFileObject['metadata']] !== undefined))
  // As legacy, only the scanned tags are compared: a tag removed from the file stays when no other tag changed.
  const sameTags = Object.entries(scanned.metaTags).every(([tag, value]) => existing.metaTags?.[tag] === value)
  return audioFileToJSON({ ...scanned, addedAt, updatedAt, manuallyVerified, metadata: { ...existing.metadata, ...metadata }, metaTags: sameTags ? existing.metaTags : scanned.metaTags })
}

/**
 * `audioFile` with the inode, times and item folder of the scanned `file`, itself when it is up to date, null when the file may hold
 * something else or has another name: then it has to be probed. Some file systems number their files anew, and clients download by inode.
 */
export function relinkAudioFile(audioFile: AudioFileObject, file: LibraryFileObject): AudioFileObject | null {
  if (audioFile.metadata.relPath !== file.metadata.relPath || !hasSameContent(audioFile, file)) return null
  return isAt(audioFile, file) ? audioFile : { ...audioFile, ino: file.ino, metadata: fileMetadataToJSON(file.metadata) }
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
    const book = (await loadItem(this.sc, existing.id)).media as BookExpanded
    const changes: Partial<BookRow> = {}
    const set = <Key extends keyof BookRow>(key: Key, value: BookRow[Key]) => {
      changes[key] = value
      ;(book as BookRow)[key] = value
    }

    const storedAudioFiles = book.audioFiles ?? []
    if (data.hasAudioFileChanges || data.audioLibraryFiles.length !== storedAudioFiles.length || data.hasStaleAudioFiles(storedAudioFiles)) {
      const audioFiles = await this.updateAudioFiles(existing, book, data, log)
      set('audioFiles', audioFiles)
      set('duration', totalDuration(audioFiles))
    } else if (storedAudioFiles.some((audioFile) => audioFile.exclude) && book.duration !== totalDuration(storedAudioFiles)) {
      set('duration', totalDuration(storedAudioFiles))
    }
    const coverChanged = await updateCoverFromImages(this.sc, existing.id, 'book', book, data, (path) => set('coverPath', path), log)
    this.updateEbookFile(existing, book, data, librarySettings, set, log)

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
            tx.update(libraryItems).set({ ...scannedColumns(existing), updatedAt }).where(eq(libraryItems.id, existing.id)).run()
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
    return { libraryItem: await loadItem(this.sc, existing.id), wasUpdated: Object.keys(changes).length > 0 || coverChanged || itemUpdated || linksChanged }
  }

  /** Null (logged) when the folder holds no usable audio file and no ebook. When this rejects before the commit, nothing was added; after it, the item is saved. */
  async scanNewBookLibraryItem(data: LibraryItemScanData, librarySettings: LibrarySettings, log: ScanLog): Promise<LibraryItemExpanded | null> {
    const { ctx } = this.sc
    const audioFiles = this.sc.audioFiles.runSmartTrackOrder(data.relPath, await this.sc.audioFiles.executeMediaFileScans(data.mediaType, data, data.audioLibraryFiles))
    const ebookFile = librarySettings.audiobooksOnly ? null : this.pickEbookFile(data.ebookLibraryFiles)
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
    return loadItem(this.sc, id)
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

  /**
   * The book's audio files after removals, changes and additions on disk, in track order. Each file on disk has one entry: legacy adds a
   * second one when the stored inode is old, and keeps one whose file is gone.
   */
  private async updateAudioFiles(existing: LibraryItemRow, book: BookExpanded, data: LibraryItemScanData, log: ScanLog): Promise<AudioFileObject[]> {
    const stored = book.audioFiles ?? []
    const files = data.matchAudioFiles(stored)
    // Of several entries for one file, an enabled one stays, if possible the one with its inode.
    const rank = (audioFile: AudioFileObject, file: LibraryFileObject) => (audioFile.exclude ? 2 : 0) + (audioFile.ino === file.ino ? 0 : 1)
    const entries = new Map<LibraryFileObject, AudioFileObject>()
    for (const [i, file] of files.entries()) {
      const current = file && entries.get(file)
      if (file && (!current || rank(stored[i]!, file) < rank(current, file))) entries.set(file, stored[i]!)
    }
    const dropped = stored.filter((audioFile, i) => !files[i] || entries.get(files[i]) !== audioFile)
    for (const { metadata } of dropped) debug(log, `Audio file "${metadata.relPath}" of book "${book.title}" is gone or has another entry - removing the entry`)

    const modified = data.audioLibraryFilesModified.map((file) => file.new)
    const samePath = (a: { metadata: { path: string } }) => (b: { metadata: { path: string } }) => a.metadata.path === b.metadata.path
    const changed: LibraryFileObject[] = []
    const relinked = new Map<AudioFileObject, AudioFileObject>()
    for (const [file, audioFile] of entries) {
      const same = data.isAudioFileEdited(file) ? null : relinkAudioFile(audioFile, file)
      if (same) relinked.set(audioFile, same)
      else changed.push(file)
    }

    const known = [...entries.keys()]
    const isNew = (file: LibraryFileObject) => !known.some(samePath(file))
    const added = [...modified.filter((file) => getLibraryFileType(file.metadata.ext) === 'audio'), ...data.audioLibraryFilesAdded].filter(isNew)
    const unset = data.audioLibraryFiles.filter((file) => isNew(file) && !added.some(samePath(file)))
    for (const file of unset) debug(log, `Existing audio library file "${file.metadata.relPath}" was not set on book "${book.title}" so setting it now`)

    const newFiles = [...added, ...unset]
    const scanned = await this.sc.audioFiles.executeMediaFileScans('book', data, [...changed, ...newFiles])
    const audioFiles = stored
      .filter((audioFile) => !dropped.includes(audioFile))
      .map((audioFile) => {
        const file = files[stored.indexOf(audioFile)]!
        const update = scanned.find(samePath(file))
        if (!update) return relinked.get(audioFile) ?? audioFile
        const updated = updateAudioFileFromScan(audioFile, update)
        // As legacy, a disabled track with other content is enabled again; a renamed one stays as it is.
        return hasSameContent(audioFile, file) ? { ...updated, exclude: audioFile.exclude } : updated
      })
    // Only inodes or the item folder were replaced: the tracks stay in the order the user gave them.
    if (!dropped.length && !changed.length && !newFiles.length) return audioFiles
    audioFiles.push(...scanned.filter((audioFile) => newFiles.some(samePath(audioFile))))
    return this.sc.audioFiles.runSmartTrackOrder(existing.relPath!, audioFiles)
  }

  private updateEbookFile(existing: LibraryItemRow, book: BookExpanded, data: LibraryItemScanData, { audiobooksOnly }: LibrarySettings, set: (key: 'ebookFile', value: EBookFileObject | null) => void, log: ScanLog): void {
    // A book with audio and no ebook: the user may have made its ebooks supplementary, so only the others are looked at.
    const keepsSupplementary = !book.ebookFile && !!book.audioFiles?.length
    const isStoredSupplementary = (file: LibraryFileObject) => !data.ebookLibraryFilesAdded.includes(file) && existing.libraryFiles!.some((lf) => lf.metadata.path === file.metadata.path && lf.isSupplementary)
    const file = book.ebookFile && !audiobooksOnly ? data.matchEbookFile(book.ebookFile) : undefined
    if (book.ebookFile && !file) set('ebookFile', null)
    // Changed by this scan, or stored with an old path or inode.
    const modified = file && data.ebookLibraryFilesModified.find((lf) => lf.new.metadata.path === file.metadata.path)?.new
    if (file && (modified || !isAt(book.ebookFile!, file))) {
      debug(log, `Updating book ebook file "${book.ebookFile!.metadata.path}" => "${file.metadata.path}" for book "${book.title}"`)
      set('ebookFile', ebookFileToJSON({ ...(modified ?? file), ebookFormat: '' })) // the format is taken from the extension
    }

    const files = data.ebookLibraryFiles.filter((file) => !keepsSupplementary || !isStoredSupplementary(file))
    const found = !book.ebookFile && !audiobooksOnly && this.pickEbookFile(files)
    if (found) set('ebookFile', found)
  }

  /** The first epub, else the first ebook. As legacy, a library file plus its format. */
  private pickEbookFile(files: LibraryFileObject[]): EBookFileObject | null {
    const formatOf = (ext: string) => ext.slice(1).toLowerCase()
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

  /** The keys abmetadata.ts reads. */
  private saveMetadataFile(item: Parameters<typeof saveMetadataFile>[1], book: BookMetadataValues, log: ScanLog): Promise<void> {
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
    return saveMetadataFile(this.sc, item, json, log)
  }
}
