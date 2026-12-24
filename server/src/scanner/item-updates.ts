// What the book and podcast scanners share when they save a library item.
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { LibraryItemRow } from '../db/schema'
import { LogLevel } from '../lib/logger'
import type { LibraryItemExpanded } from '../services/library-items'
import type { ScanContext } from './context'
import { libraryFileFromPath } from './file-objects'
import { getFileTimestampsWithIno } from './file-utils'
import { cutText } from './log-text'
import type { ScanLog } from './scan-log'

export interface RescanResult {
  libraryItem: LibraryItemExpanded
  wasUpdated: boolean
  /** The folder could not be read completely, so nothing was changed or saved. */
  leftAlone?: true
}

/** The parts of a library item that writing its metadata.json reads and changes. */
type ItemFiles = Pick<LibraryItemRow, 'id' | 'path' | 'isFile' | 'libraryFiles' | 'mtime' | 'ctime' | 'size'>

export const sameValues = (a: string[], b: string[]): boolean => a.every((value) => b.includes(value)) && b.every((value) => a.includes(value))

/** Metadata holds text from files of any size. */
export const debug = (log: ScanLog, text: string): void => log.addLog(LogLevel.DEBUG, cutText(text))

export async function loadItem(sc: ScanContext, id: string): Promise<LibraryItemExpanded> {
  const item = await sc.ctx.libraryItems.getExpandedById(id)
  if (!item) throw new Error(`Library item "${id}" was deleted while it was scanned`)
  return item
}

/** The columns a scan changes. Not the whole row: triggers set its title and author names. */
export function scannedColumns({ ino, path, relPath, isFile, libraryFolderId, libraryFiles, isMissing, mtime, ctime, birthtime, size, lastScan, lastScanVersion }: LibraryItemRow) {
  return { ino, path, relPath, isFile, libraryFolderId, libraryFiles, isMissing, mtime, ctime, birthtime, size, lastScan, lastScanVersion }
}

/**
 * Writes metadata.json into the item folder (`storeMetadataWithItem`, folders only) or the metadata folder. In the item folder it is added
 * to, or refreshed in, `item.libraryFiles`, with the folder's times and the new size; the caller saves them. A failure is only logged.
 */
export async function saveMetadataFile(sc: ScanContext, item: ItemFiles, json: object, log: ScanLog): Promise<void> {
  const { config, settings } = sc.ctx
  const { storeMetadataWithItem, metadataFileFormat } = settings.serverSettings
  const storeWithItem = storeMetadataWithItem && !item.isFile
  const dir = storeWithItem ? item.path! : join(config.metadataPath, 'items', item.id)
  if (!storeWithItem) await mkdir(dir, { recursive: true })
  const metadataFilePath = join(dir, `metadata.${metadataFileFormat}`)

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
