// Legacy scanner/AbsMetadataFileScanner.js, OpfFileScanner.js and NfoFileScanner.js: metadata files next to the media.
import { join } from 'node:path'
import type { LibraryFileObject } from '../db/json-types'
import { pathExists } from '../lib/legacy-utils'
import { LogLevel } from '../lib/logger'
import { readNfoFile, readTextFile } from './file-utils'
import type { LibraryItemScanData } from './library-item-scan-data'
import { parseAbMetadataJson } from './parsers/abmetadata'
import { parseNfoMetadata } from './parsers/nfo'
import { parseOpfMetadataXML } from './parsers/opf'
import type { ScanLog } from './scan-log'
import type { BookScanMetadata, PodcastScanMetadata } from './types'

/** Copies what a source found into `bookMetadata`; empty values and lists leave it as it is. */
export function applyBookMetadata(bookMetadata: BookScanMetadata, found: { [K in keyof BookScanMetadata]?: BookScanMetadata[K] | null }): void {
  for (const [key, value] of Object.entries(found)) {
    if (Array.isArray(value) ? value.length : value) Object.assign(bookMetadata, { [key]: value })
  }
}

/**
 * The values of the item's `metadata.json`, else of the one an existing item has in `<metadataPath>/items/<id>`. Empty values and lists
 * are kept, but not `null`.
 */
async function readMetadataJson(mediaType: 'book' | 'podcast', log: ScanLog, data: LibraryItemScanData, existingLibraryItemId: string | null, metadataPath: string): Promise<Array<[key: string, value: unknown]>> {
  let path = data.metadataJsonLibraryFile?.metadata.path
  let text = path ? await readTextFile(path) : ''
  if (!text && existingLibraryItemId) {
    path = join(metadataPath, 'items', existingLibraryItemId, 'metadata.json')
    if (await pathExists(path)) text = await readTextFile(path)
  }
  if (!text) return []

  log.addLog(LogLevel.INFO, `Found metadata file "${path}"`)
  return Object.entries(parseAbMetadataJson(text, mediaType) ?? {}).filter(([, value]) => value !== null)
}

const isEmptyList = (value: unknown) => Array.isArray(value) && !value.length

export async function scanBookMetadataFile(log: ScanLog, data: LibraryItemScanData, bookMetadata: BookScanMetadata, existingLibraryItemId: string | null, metadataPath: string): Promise<void> {
  for (const [key, value] of await readMetadataJson('book', log, data, existingLibraryItemId, metadataPath)) {
    if (['authors', 'genres', 'tags', 'chapters'].includes(key) && isEmptyList(value)) continue
    Object.assign(bookMetadata, { [key]: value })
  }
}

export async function scanPodcastMetadataFile(log: ScanLog, data: LibraryItemScanData, podcastMetadata: PodcastScanMetadata, existingLibraryItemId: string | null, metadataPath: string): Promise<void> {
  for (const [key, value] of await readMetadataJson('podcast', log, data, existingLibraryItemId, metadataPath)) {
    if (key === 'tags' && isEmptyList(value)) continue
    Object.assign(podcastMetadata, { [key]: value })
  }
}

export async function scanBookOpfFile(opfFile: LibraryFileObject, bookMetadata: BookScanMetadata): Promise<void> {
  const xml = await readTextFile(opfFile.metadata.path)
  const opfMetadata = xml ? await parseOpfMetadataXML(xml) : null
  if (opfMetadata) applyBookMetadata(bookMetadata, opfMetadata)
}

export async function scanBookNfoFile(nfoFile: LibraryFileObject, bookMetadata: BookScanMetadata): Promise<void> {
  const nfoMetadata = parseNfoMetadata(await readNfoFile(nfoFile.metadata.path))
  if (!nfoMetadata) return
  const { series, sequence, ...found } = nfoMetadata
  applyBookMetadata(bookMetadata, { ...found, series: series ? [{ name: series, sequence: sequence || null }] : [] })
}
