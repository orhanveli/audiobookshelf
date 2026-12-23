// Which item of the database each item found on disk is.
import { eq } from 'drizzle-orm'
import { setImmediate } from 'node:timers/promises'
import type { Db } from '../db'
import type { LibraryFileObject } from '../db/json-types'
import { libraryItems, type LibraryItemRow } from '../db/schema'
import { LogLevel } from '../lib/logger'
import { getLibraryFileType } from '../serializers/files'
import { isGone } from './file-utils'
import type { LibraryItemScanData } from './library-item-scan-data'
import type { ScanLog } from './scan-log'

export type StoredItem = Pick<LibraryItemRow, 'id' | 'path' | 'ino' | 'isFile' | 'title' | 'libraryFolderId'>

const inodeAndSize = ({ ino, metadata }: LibraryFileObject): string => `${ino}:${metadata.size}`

/** The same for two folders that hold the same audio files, by inode and size, whatever their names; '' without audio files. */
export const audioFilesKey = (files: LibraryFileObject[] | null): string =>
  (files ?? [])
    .filter((file) => getLibraryFileType(file.metadata.ext) === 'audio')
    .map(inodeAndSize)
    .sort()
    .join()

/**
 * By item id: what the scan found of it. Matches are taken out of `found`; the rest is new. First all items by path. Then the others by
 * inode, also when a single file got a folder or left it; last, for folders that are gone, by all their audio files (#5379).
 * An inode number alone proves nothing: another disk has the same ones, and ext4 gives that of a deleted folder to the next new one.
 * So one stored file has to be there too, with its inode and size. Stops early when `isCanceled`.
 */
export async function matchItems(db: Db, stored: StoredItem[], found: Set<LibraryItemScanData>, log: ScanLog, isCanceled: () => boolean): Promise<Map<string, LibraryItemScanData>> {
  const matches = new Map<string, LibraryItemScanData>()
  const take = ({ id }: StoredItem, data: LibraryItemScanData) => {
    matches.set(id, data)
    found.delete(data)
  }
  const byPath = Map.groupBy(found, (data) => data.path)
  const notAtPath = stored.filter((item) => {
    const atPath = byPath.get(item.path!)?.find((data) => found.has(data))
    if (atPath) take(item, atPath)
    return !atPath
  })

  const unmatched: Array<{ item: StoredItem; audioFiles: string }> = []
  for (const item of notAtPath) {
    if (isCanceled()) return matches
    const [row] = await db.select({ libraryFiles: libraryItems.libraryFiles }).from(libraryItems).where(eq(libraryItems.id, item.id))
    const fileInodes = new Set(row?.libraryFiles?.map((file) => file.ino))
    const storedFiles = new Set(row?.libraryFiles?.map(inodeAndSize))
    const moved = [...found].find((data) => (data.ino === item.ino || (data.isFile && fileInodes.has(data.ino)) || (item.isFile && data.libraryFiles.some((file) => file.ino === item.ino))) && data.libraryFiles.some((file) => storedFiles.has(inodeAndSize(file))))
    if (moved) {
      log.addLog(LogLevel.INFO, `Library item with path "${item.path}" was not found, but library item inode "${item.ino}" was found at path "${moved.path}"`)
      take(item, moved)
    } else if (!item.isFile) unmatched.push({ item, audioFiles: audioFilesKey(row?.libraryFiles ?? null) })
    await setImmediate()
  }

  const gone = Map.groupBy(unmatched.filter(({ audioFiles }) => audioFiles), ({ audioFiles }) => audioFiles)
  if (!gone.size) return matches
  const candidates = Map.groupBy([...found].filter((data) => !data.isFile), (data) => audioFilesKey(data.libraryFiles))
  for (const [audioFiles, items] of gone) {
    const folders = candidates.get(audioFiles) ?? []
    if (items.length !== 1 || folders.length !== 1 || !(await isGone(items[0]!.item.path!))) continue
    log.addLog(LogLevel.INFO, `Library item with path "${items[0]!.item.path}" was not found, but its audio files were found at path "${folders[0]!.path}"`)
    take(items[0]!.item, folders[0]!)
  }
  return matches
}
