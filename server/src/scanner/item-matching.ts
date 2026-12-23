// Which item of the database each item found on disk is.
import { and, eq, or, sql } from 'drizzle-orm'
import { setImmediate } from 'node:timers/promises'
import type { Db } from '../db'
import type { LibraryFileObject } from '../db/json-types'
import { libraryItems, type LibraryItemRow } from '../db/schema'
import { LogLevel } from '../lib/logger'
import type { LibraryWithFolders } from '../services/libraries'
import { getLibraryFileType } from '../serializers/files'
import { isGone, recurseFiles } from './file-utils'
import type { LibraryItemScanData } from './library-item-scan-data'
import type { ScanLog } from './scan-log'
import { groupFileItemsIntoLibraryItemDirs } from './scandir'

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
 * True for what is this item in another place: the folder or file has its inode, or a single file got a folder or left it. An inode
 * number alone proves nothing: another disk has the same ones, and ext4 gives that of a deleted folder to the next new one. So one
 * stored file has to be there too, with its inode and size.
 */
function isMovedItem(item: Pick<LibraryItemRow, 'ino' | 'isFile' | 'libraryFiles'>): (data: LibraryItemScanData) => boolean {
  const fileInodes = new Set(item.libraryFiles?.map((file) => file.ino))
  const storedFiles = new Set(item.libraryFiles?.map(inodeAndSize))
  return (data) => (data.ino === item.ino || (data.isFile && fileInodes.has(data.ino)) || (!!item.isFile && data.libraryFiles.some((file) => file.ino === item.ino))) && data.libraryFiles.some((file) => storedFiles.has(inodeAndSize(file)))
}

/** True when a library scan would find an item at this path: a media file, or a folder with media of its own. Also when that cannot be told. */
async function isAtItsPath(item: LibraryItemRow, library: LibraryWithFolders): Promise<boolean> {
  if (await isGone(item.path!)) return false
  const folder = library.folders.find(({ id }) => id === item.libraryFolderId)
  if (item.isFile || !folder) return !!folder
  const { files, unread } = await recurseFiles(item.path!, folder.path)
  const fromLibraryFolder = files.map((file) => ({ ...file, deep: file.path.split('/').length - 1 }))
  return unread.length > 0 || item.relPath! in groupFileItemsIntoLibraryItemDirs(library.mediaType as 'book' | 'podcast', fromLibraryFolder, !!library.settings?.audiobooksOnly)
}

/**
 * The item of the library that was moved to a folder or file where none is known: the rules of `matchItems` for one of them.
 * `keepers` are the items that fit but are still at their path, so it was a file of theirs that was moved or linked.
 */
export async function findMovedItem(db: Db, library: LibraryWithFolders, data: LibraryItemScanData): Promise<{ moved: StoredItem | null; keepers: StoredItem[] }> {
  const audioFiles = data.isFile ? '' : audioFilesKey(data.libraryFiles)
  // An item that fits holds this file: the single file itself, or one of the audio files, which all have to fit.
  const file = data.isFile ? data.libraryFiles[0] : data.libraryFiles.find(({ metadata }) => getLibraryFileType(metadata.ext) === 'audio')
  const inodes = JSON.stringify(data.libraryFiles.map(({ ino }) => ino))
  const candidates = await db
    .select()
    .from(libraryItems)
    .where(
      and(
        eq(libraryItems.libraryId, library.id),
        or(eq(libraryItems.ino, data.ino), and(eq(libraryItems.isFile, true), sql`${libraryItems.ino} IN (SELECT value FROM json_each(${inodes}))`), file && sql`instr(${libraryItems.libraryFiles}, ${`"ino":"${file.ino}"`}) > 0`)
      )
    )
    .orderBy(sql`${libraryItems.ino} = ${data.ino} DESC, ${libraryItems}.rowid`)
  const keepers: StoredItem[] = []
  for (const item of candidates) {
    if (!isMovedItem(item)(data)) continue
    if (!(await isAtItsPath(item, library))) return { moved: item, keepers }
    keepers.push(item)
  }
  if (!audioFiles) return { moved: null, keepers }

  const sameFiles = candidates.filter((item) => !item.isFile && audioFilesKey(item.libraryFiles) === audioFiles)
  return { moved: sameFiles.length === 1 && (await isGone(sameFiles[0]!.path!)) ? sameFiles[0]! : null, keepers }
}

/**
 * By item id: what the scan found of it. Matches are taken out of `found`; the rest is new. First all items by path. Then the others by
 * inode (`isMovedItem`); last, for folders that are gone, by all their audio files (#5379). Stops early when `isCanceled`.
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
    const moved = [...found].find(isMovedItem({ ...item, libraryFiles: row?.libraryFiles ?? null }))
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
