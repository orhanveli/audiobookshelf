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

/** The same for two folders that hold the same audio files, whatever their names; '' without audio files. */
export const audioInodes = (files: LibraryFileObject[] | null): string =>
  (files ?? [])
    .filter((file) => getLibraryFileType(file.metadata.ext) === 'audio')
    .map((file) => file.ino)
    .sort()
    .join()

/**
 * By item id: what the scan found of it. Matches are taken out of `found`; the rest is new. As legacy, item by item: by path, else by
 * inode, also when a single file got a folder or left it. Then, for folders that are gone, by the inodes of all their audio files (#5379).
 */
export async function matchItems(db: Db, stored: StoredItem[], found: Set<LibraryItemScanData>, log: ScanLog): Promise<Map<string, LibraryItemScanData>> {
  const matches = new Map<string, LibraryItemScanData>()
  const take = ({ id }: StoredItem, data: LibraryItemScanData) => {
    matches.set(id, data)
    found.delete(data)
  }
  const byPath = Map.groupBy(found, (data) => data.path)
  const unmatched: Array<{ item: StoredItem; inodes: string }> = []
  for (const item of stored) {
    const atPath = byPath.get(item.path!)?.find((data) => found.has(data))
    if (atPath) {
      take(item, atPath)
      continue
    }
    const [row] = await db.select({ libraryFiles: libraryItems.libraryFiles }).from(libraryItems).where(eq(libraryItems.id, item.id))
    const fileInodes = new Set(row?.libraryFiles?.map((file) => file.ino))
    const moved = [...found].find((data) => data.ino === item.ino || (data.isFile && fileInodes.has(data.ino)) || (item.isFile && data.libraryFiles.some((file) => file.ino === item.ino)))
    if (moved) {
      log.addLog(LogLevel.INFO, `Library item with path "${item.path}" was not found, but library item inode "${item.ino}" was found at path "${moved.path}"`)
      take(item, moved)
    } else if (!item.isFile) unmatched.push({ item, inodes: audioInodes(row?.libraryFiles ?? null) })
    await setImmediate()
  }

  const gone = Map.groupBy(unmatched.filter(({ inodes }) => inodes), ({ inodes }) => inodes)
  if (!gone.size) return matches
  const candidates = Map.groupBy([...found].filter((data) => !data.isFile), (data) => audioInodes(data.libraryFiles))
  for (const [inodes, items] of gone) {
    const folders = candidates.get(inodes) ?? []
    if (items.length !== 1 || folders.length !== 1 || !(await isGone(items[0]!.item.path!))) continue
    log.addLog(LogLevel.INFO, `Library item with path "${items[0]!.item.path}" was not found, but its audio files were found at path "${folders[0]!.path}"`)
    take(items[0]!.item, folders[0]!)
  }
  return matches
}
