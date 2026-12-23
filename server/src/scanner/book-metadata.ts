// Legacy scanner/BookScanner.js `getBookMetadataFromScanData` and `BookMetadataSourceHandler`.
import type { AudioFileObject, LibrarySettings } from '../db/json-types'
import { LogLevel } from '../lib/logger'
import { sanitize } from '../lib/sanitize'
import { getTitleIgnorePrefix } from '../lib/sorting'
import { defaultLibrarySettings } from '../services/libraries/writes'
import type { ScanContext } from './context'
import { readTextFile } from './file-utils'
import type { LibraryItemScanData } from './library-item-scan-data'
import { applyBookMetadata, scanBookMetadataFile, scanBookNfoFile, scanBookOpfFile } from './metadata-files'
import type { EbookScanData } from './parsers/ebook'
import { dedupeNames, parse as parseNameString } from './parsers/name-string'
import type { ScanLog } from './scan-log'
import type { BookScanMetadata } from './types'

/** Description from desc.txt, narrators from the first line of reader.txt. */
async function scanTxtFiles(data: LibraryItemScanData, bookMetadata: BookScanMetadata): Promise<void> {
  if (data.descTxtLibraryFile) {
    const description = (await readTextFile(data.descTxtLibraryFile.metadata.path)).trim()
    if (description) bookMetadata.description = description
  }
  if (data.readerTxtLibraryFile) {
    const narrators = (await readTextFile(data.readerTxtLibraryFile.metadata.path)).split(/\r?\n/)[0]!.trim()
    if (narrators) bookMetadata.narrators = parseNameString(narrators)?.names || []
  }
}

/** The book's metadata from every source in the library's order of precedence: a later source replaces what an earlier one found. */
export async function getBookMetadataFromScanData(
  sc: ScanContext,
  audioFiles: AudioFileObject[],
  ebookScanData: EbookScanData | null,
  data: LibraryItemScanData,
  log: ScanLog,
  librarySettings: LibrarySettings,
  existingLibraryItemId: string | null = null
): Promise<BookScanMetadata> {
  const bookMetadata: BookScanMetadata = {
    title: data.mediaMetadata.title,
    titleIgnorePrefix: undefined,
    subtitle: undefined,
    publishedYear: undefined,
    publisher: undefined,
    description: undefined,
    isbn: undefined,
    asin: undefined,
    language: undefined,
    narrators: [],
    genres: [],
    tags: [],
    authors: [],
    series: [],
    chapters: [],
    explicit: undefined,
    abridged: undefined,
    coverPath: undefined
  }

  // A Map: the names come from the library settings.
  const sources = new Map<string, () => void | Promise<void>>([
    ['folderStructure', () => data.setBookMetadataFromFilenames(bookMetadata)],
    [
      'audioMetatags',
      () => {
        if (audioFiles.length) sc.audioFiles.setBookMetadataFromAudioMetaTags(bookMetadata.title || data.mediaMetadata.title, audioFiles, bookMetadata, log)
        else if (ebookScanData?.metadata) applyBookMetadata(bookMetadata, ebookScanData.metadata)
      }
    ],
    ['nfoFile', () => (data.metadataNfoLibraryFile ? scanBookNfoFile(data.metadataNfoLibraryFile, bookMetadata) : undefined)],
    ['txtFiles', () => scanTxtFiles(data, bookMetadata)],
    ['opfFile', () => (data.metadataOpfLibraryFile ? scanBookOpfFile(data.metadataOpfLibraryFile, bookMetadata) : undefined)],
    ['absMetadata', () => scanBookMetadataFile(log, data, bookMetadata, existingLibraryItemId, sc.ctx.config.metadataPath)]
  ])

  const metadataPrecedence = librarySettings.metadataPrecedence || defaultLibrarySettings('book').metadataPrecedence!
  log.addLog(LogLevel.DEBUG, `"${bookMetadata.title}" Getting metadata with precedence [${metadataPrecedence.join(', ')}]`)
  for (const metadataSource of metadataPrecedence) {
    const applySource = sources.get(metadataSource)
    if (applySource) await applySource()
    else log.addLog(LogLevel.ERROR, `Invalid metadata source "${metadataSource}"`)
  }

  const images = data.imageLibraryFiles.map((lf) => lf.metadata.path)
  if (images.length) bookMetadata.coverPath = images.find((path) => /\/cover\.[^./]*$/.test(path)) || images[0]

  bookMetadata.titleIgnorePrefix = getTitleIgnorePrefix(bookMetadata.title, sc.ctx.settings.serverSettings.sortingPrefixes)

  // Clients render it as HTML. Here, after the last source, since not every source cleans its own.
  if (bookMetadata.description) bookMetadata.description = sanitize(bookMetadata.description)

  // A repeated name would insert the same bookAuthor or bookSeries twice and abort the scan.
  bookMetadata.authors = dedupeNames(bookMetadata.authors)
  const seriesNames = new Set<string>()
  bookMetadata.series = bookMetadata.series.filter(({ name }) => {
    if (!name || seriesNames.has(name)) return false
    seriesNames.add(name)
    return true
  })

  return bookMetadata
}
