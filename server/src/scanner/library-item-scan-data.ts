// Legacy scanner/LibraryItemScanData.js: what a scan found on disk for one library item.
import type { AudioFileObject, EBookFileObject, LibraryFileObject } from '../db/json-types'
import type { LibraryItemRow } from '../db/schema'
import { LogLevel } from '../lib/logger'
import { getLibraryFileType, type LibraryFileType } from '../serializers/files'
import { SERVER_VERSION } from '../version'
import type { ScanLog } from './scan-log'
import type { FilenameMetadata } from './scandir'

export interface LibraryItemScanDataInput {
  libraryFolderId: string
  libraryId: string
  mediaType: 'book' | 'podcast'
  ino: string
  mtimeMs: number
  ctimeMs: number
  birthtimeMs: number
  path: string
  relPath: string
  isFile: boolean
  mediaMetadata: FilenameMetadata
  libraryFiles: LibraryFileObject[]
}

export interface LibraryFileModifiedObject {
  old: LibraryFileObject
  new: LibraryFileObject
}

const isType = (type: LibraryFileType) => (lf: LibraryFileObject) => getLibraryFileType(lf.metadata.ext) === type
const oldIsType = (type: LibraryFileType) => (lf: LibraryFileModifiedObject) => isType(type)(lf.old)

const COMPARED_KEYS = ['libraryFolderId', 'ino', 'path', 'relPath', 'isFile'] as const
const COMPARED_TIMES = ['mtime', 'birthtime', 'ctime'] as const

export class LibraryItemScanData {
  readonly libraryFolderId: string
  readonly libraryId: string
  readonly mediaType: 'book' | 'podcast'
  readonly ino: string
  readonly mtimeMs: number
  readonly ctimeMs: number
  readonly birthtimeMs: number
  readonly path: string
  readonly relPath: string
  readonly isFile: boolean
  readonly mediaMetadata: FilenameMetadata
  readonly libraryFiles: LibraryFileObject[]

  // Set by `checkLibraryItemData`; undefined before it, as legacy.
  hasChanges!: boolean
  hasPathChange!: boolean
  libraryFilesRemoved: LibraryFileObject[] = []
  libraryFilesAdded: LibraryFileObject[] = []
  libraryFilesModified: LibraryFileModifiedObject[] = []
  /** Entries dropped because another entry has their file now. */
  libraryFilesMerged: LibraryFileObject[] = []

  constructor(data: LibraryItemScanDataInput) {
    this.libraryFolderId = data.libraryFolderId
    this.libraryId = data.libraryId
    this.mediaType = data.mediaType
    this.ino = data.ino
    this.mtimeMs = data.mtimeMs
    this.ctimeMs = data.ctimeMs
    this.birthtimeMs = data.birthtimeMs
    this.path = data.path
    this.relPath = data.relPath
    this.isFile = data.isFile
    this.mediaMetadata = data.mediaMetadata
    this.libraryFiles = data.libraryFiles
  }

  /** The columns of a new library item. */
  get libraryItemObject() {
    return {
      ino: this.ino,
      path: this.path,
      relPath: this.relPath,
      mediaType: this.mediaType,
      isFile: this.isFile,
      mtime: new Date(this.mtimeMs),
      ctime: new Date(this.ctimeMs),
      birthtime: new Date(this.birthtimeMs),
      lastScan: new Date(),
      lastScanVersion: SERVER_VERSION,
      libraryFiles: this.libraryFiles,
      libraryId: this.libraryId,
      libraryFolderId: this.libraryFolderId,
      size: this.libraryFiles.reduce((size, lf) => size + (!isNaN(lf.metadata.size) ? Number(lf.metadata.size) : 0), 0)
    }
  }

  get hasLibraryFileChanges(): number {
    return this.libraryFilesRemoved.length + this.libraryFilesModified.length + this.libraryFilesAdded.length + this.libraryFilesMerged.length
  }
  get hasAudioFileChanges(): boolean {
    return this.audioLibraryFilesRemoved.length + this.audioLibraryFilesAdded.length + this.audioLibraryFilesModified.length > 0
  }

  get audioLibraryFilesModified(): LibraryFileModifiedObject[] {
    return this.libraryFilesModified.filter(oldIsType('audio'))
  }
  get audioLibraryFilesRemoved(): LibraryFileObject[] {
    return this.libraryFilesRemoved.filter(isType('audio'))
  }
  get audioLibraryFilesAdded(): LibraryFileObject[] {
    return this.libraryFilesAdded.filter(isType('audio'))
  }
  get audioLibraryFiles(): LibraryFileObject[] {
    return this.libraryFiles.filter(isType('audio'))
  }

  get imageLibraryFilesModified(): LibraryFileModifiedObject[] {
    return this.libraryFilesModified.filter(oldIsType('image'))
  }
  get imageLibraryFilesRemoved(): LibraryFileObject[] {
    return this.libraryFilesRemoved.filter(isType('image'))
  }
  get imageLibraryFilesAdded(): LibraryFileObject[] {
    return this.libraryFilesAdded.filter(isType('image'))
  }
  get imageLibraryFiles(): LibraryFileObject[] {
    return this.libraryFiles.filter(isType('image'))
  }

  get ebookLibraryFilesModified(): LibraryFileModifiedObject[] {
    return this.libraryFilesModified.filter(oldIsType('ebook'))
  }
  get ebookLibraryFilesRemoved(): LibraryFileObject[] {
    return this.libraryFilesRemoved.filter(isType('ebook'))
  }
  get ebookLibraryFilesAdded(): LibraryFileObject[] {
    return this.libraryFilesAdded.filter(isType('ebook'))
  }
  get ebookLibraryFiles(): LibraryFileObject[] {
    return this.libraryFiles.filter(isType('ebook'))
  }

  get descTxtLibraryFile(): LibraryFileObject | undefined {
    return this.fileNamed('desc.txt')
  }
  get readerTxtLibraryFile(): LibraryFileObject | undefined {
    return this.fileNamed('reader.txt')
  }
  get metadataAbsLibraryFile(): LibraryFileObject | undefined {
    return this.fileNamed('metadata.abs')
  }
  get metadataJsonLibraryFile(): LibraryFileObject | undefined {
    return this.fileNamed('metadata.json')
  }
  get metadataOpfLibraryFile(): LibraryFileObject | undefined {
    return this.libraryFiles.find((lf) => lf.metadata.ext.toLowerCase() === '.opf')
  }
  get metadataNfoLibraryFile(): LibraryFileObject | undefined {
    return this.libraryFiles.find((lf) => lf.metadata.ext.toLowerCase() === '.nfo')
  }
  private fileNamed(filename: string): LibraryFileObject | undefined {
    return this.libraryFiles.find((lf) => lf.metadata.filename === filename)
  }

  /**
   * Compares the row with the scan and updates it in place; true when anything changed. Legacy saves here: the caller saves the row,
   * with a new `updatedAt` (Sequelize's `save()` sets it).
   */
  async checkLibraryItemData(existing: LibraryItemRow, log: ScanLog): Promise<boolean> {
    this.hasChanges = false
    this.hasPathChange = false
    // The columns Sequelize's `changed()` would list, for the log line below.
    const changedColumns = new Set<string>()

    for (const key of COMPARED_KEYS) {
      if (existing[key] === this[key]) continue
      log.addLog(LogLevel.DEBUG, `Library item "${existing.relPath}" key "${key}" changed from "${existing[key]}" to "${this[key]}"`)
      Object.assign(existing, { [key]: this[key] })
      changedColumns.add(key)
      if (key === 'relPath' || key === 'path') this.hasPathChange = true
    }
    for (const key of COMPARED_TIMES) {
      const scanned = this[`${key}Ms`]
      if (existing[key]?.valueOf() === scanned) continue
      log.addLog(LogLevel.DEBUG, `Library item "${existing.relPath}" key "${key}" changed from "${existing[key]?.valueOf()}" to "${scanned}"`)
      existing[key] = new Date(scanned)
      changedColumns.add(key)
    }
    if (existing.isMissing) {
      log.addLog(LogLevel.DEBUG, `Library item "${existing.relPath}" was missing but now found`)
      existing.isMissing = false
      changedColumns.add('isMissing')
    }
    this.hasChanges = changedColumns.size > 0

    this.libraryFilesRemoved = []
    this.libraryFilesModified = []
    this.libraryFilesMerged = []
    let added = [...this.libraryFiles]
    const storedPaths = new Set(existing.libraryFiles!.map((file) => file.metadata.path))
    const taken = new Set<LibraryFileObject>()
    for (const file of existing.libraryFiles!) {
      // By path first, then by inode.
      let match = this.libraryFiles.find((lf) => lf.metadata.path === file.metadata.path)
      if (!match) {
        match = this.libraryFiles.find((lf) => lf.ino === file.ino)
        if (match) log.addLog(LogLevel.INFO, `Library file with path "${file.metadata.path}" not found, but found file with matching inode value "${file.ino}" at path "${match.metadata.path}"`)
      }
      if (!match) {
        log.addLog(LogLevel.INFO, `Library file "${file.metadata.path}" was removed from library item "${existing.relPath}"`)
        this.libraryFilesRemoved.push(file)
        existing.libraryFiles = existing.libraryFiles!.filter((lf) => lf !== file)
        changedColumns.add('libraryFiles')
        this.hasChanges = true
        continue
      }
      // The file moved over that of another entry, or is stored twice. Legacy keeps both entries for the one file.
      if (taken.has(match) || (match.metadata.path !== file.metadata.path && storedPaths.has(match.metadata.path))) {
        log.addLog(LogLevel.INFO, `Library file "${file.metadata.path}" of library item "${existing.relPath}" is another entry's file "${match.metadata.path}" - keeping one entry`)
        this.libraryFilesMerged.push(file)
        existing.libraryFiles = existing.libraryFiles!.filter((lf) => lf !== file)
        changedColumns.add('libraryFiles')
        this.hasChanges = true
        continue
      }
      taken.add(match)
      added = added.filter((lf) => lf !== match)
      const before = structuredClone(file)
      if (this.compareUpdateLibraryFile(existing.path, file, match, log)) {
        this.libraryFilesModified.push({ old: before, new: file })
        this.hasChanges = true
      }
    }

    for (const file of added) {
      this.hasChanges = true
      log.addLog(LogLevel.INFO, `New library file found with path "${file.metadata.path}" for library item "${existing.relPath}"`)
      // An ebook that joins an existing item is supplementary.
      if (isType('ebook')(file)) file.isSupplementary = true
      existing.libraryFiles!.push(structuredClone(file))
    }
    this.libraryFilesAdded = added

    if (!this.hasChanges) return false

    const size = existing.libraryFiles!.reduce((total, lf) => total + lf.metadata.size, 0)
    // Legacy sets 0 first, then adds up: Sequelize keeps the column as changed even when the sum is the old size.
    if (existing.size !== 0 || size !== 0) changedColumns.add('size')
    existing.size = size
    existing.lastScan = new Date()
    changedColumns.add('lastScan')
    if (existing.lastScanVersion !== SERVER_VERSION) changedColumns.add('lastScanVersion')
    existing.lastScanVersion = SERVER_VERSION
    log.addLog(LogLevel.DEBUG, `Library item "${existing.relPath}" changed: [${[...changedColumns].join(',')}]`)
    return true
  }

  /** Copies inode and metadata of the scanned file into the stored one; false when they were the same. */
  private compareUpdateLibraryFile(libraryItemPath: string | null, existing: LibraryFileObject, scanned: LibraryFileObject, log: ScanLog): boolean {
    let hasChanges = false
    if (existing.ino !== scanned.ino) {
      existing.ino = scanned.ino
      hasChanges = true
    }
    // Only the keys the stored entry has.
    for (const key of Object.keys(existing.metadata) as Array<keyof LibraryFileObject['metadata']>) {
      const [from, to] = [existing.metadata[key], scanned.metadata[key]]
      if (from === to) continue
      const file = key === 'path' || key === 'relPath' ? 'Library file' : `Library file "${existing.metadata.relPath}"`
      log.addLog(LogLevel.DEBUG, `${file} for library item "${libraryItemPath}" key "${key}" changed from "${from}" to "${to}"`)
      Object.assign(existing.metadata, { [key]: to })
      hasChanges = true
    }
    if (hasChanges) existing.updatedAt = Date.now()
    return hasChanges
  }

  /**
   * The scanned file of each of these audio files of the book or podcast, undefined when there is none: by path, else by the path a file
   * had before this scan, else by inode. A file is matched in the last two ways only when no other entry has it.
   */
  matchAudioFiles(audioFiles: AudioFileObject[]): Array<LibraryFileObject | undefined> {
    const files = this.audioLibraryFiles
    const byPath = (path: string | undefined) => files.find((lf) => lf.metadata.path === path)
    const matches = audioFiles.map((audioFile) => byPath(audioFile.metadata.path))
    const taken = new Set(matches)
    return matches.map((match, i) => {
      if (match) return match
      const { ino, metadata } = audioFiles[i]!
      const moved = byPath(this.audioLibraryFilesModified.find((file) => file.old.metadata.path === metadata.path)?.new.metadata.path)
      const found = moved && !taken.has(moved) ? moved : files.find((lf) => lf.ino === ino && !taken.has(lf))
      if (found) taken.add(found)
      return found
    })
  }

  /**
   * True when these audio files of the book or podcast do not fit the scanned files: an old path or inode, and for a book also a file that
   * is gone or that two entries have. A rescan repairs it, also when the library item itself has not changed.
   */
  hasStaleAudioFiles(audioFiles: AudioFileObject[]): boolean {
    const isBook = this.mediaType === 'book'
    const files = this.matchAudioFiles(audioFiles)
    return files.some((file, i) => {
      if (!file) return isBook
      const { ino, metadata } = audioFiles[i]!
      return file.ino !== ino || file.metadata.path !== metadata.path || (isBook && files.indexOf(file) !== i)
    })
  }

  /** True when the file of a podcast episode is among the removed files, by path or else by inode, and none is at its path. */
  checkAudioFileRemoved(audioFile: AudioFileObject): boolean {
    if (this.audioLibraryFiles.some((lf) => lf.metadata.path === audioFile.metadata.path)) return false
    const removed = this.audioLibraryFilesRemoved
    return removed.some((lf) => lf.metadata.path === audioFile.metadata.path) || removed.some((lf) => lf.ino === audioFile.ino)
  }

  /** True when the book's ebook file is not among the scanned ebook files, by path or else by inode. */
  checkEbookFileRemoved(ebookFile: EBookFileObject): boolean {
    return !this.ebookLibraryFiles.some((lf) => lf.metadata.path === ebookFile.metadata.path || lf.ino === ebookFile.ino)
  }

  /** Copies what the folder names gave into `bookMetadata`; empty values leave it as it is. */
  setBookMetadataFromFilenames(bookMetadata: {
    title?: string | null
    subtitle?: string | null
    publishedYear?: string | null
    asin?: string | null
    authors?: string[]
    narrators?: string[]
    series?: Array<{ name: string; sequence: string | null }>
  }): void {
    const { title, subtitle, asin, publishedYear, authors, narrators, seriesName, seriesSequence } = this.mediaMetadata
    if (title) bookMetadata.title = title
    if (subtitle) bookMetadata.subtitle = subtitle
    if (asin) bookMetadata.asin = asin
    if (publishedYear) bookMetadata.publishedYear = publishedYear
    if (authors?.length) bookMetadata.authors = authors
    if (narrators?.length) bookMetadata.narrators = narrators
    if (seriesName) bookMetadata.series = [{ name: seriesName, sequence: seriesSequence || null }]
  }
}
