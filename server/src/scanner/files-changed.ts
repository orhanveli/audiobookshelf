// Legacy scanner/LibraryScanner.js `scanFilesChanged`: brings the items of the files the watcher reported up to date.
import { extname, join } from 'node:path'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { libraryItems, type LibraryFolderRow } from '../db/schema'
import { logger } from '../lib/logger'
import type { PendingFileUpdate, TaskHandle } from '../ports'
import type { LibraryWithFolders } from '../services/libraries'
import type { ScanContext } from './context'
import { getFilePathItemFromFileUpdate, isGone, type FilePathItem } from './file-utils'
import { findMovedItem, type StoredItem } from './item-matching'
import type { LibraryItemScanner, UpdatedItemDetails } from './library-item-scanner'
import type { OneAtATime } from './library-scanner'
import { checkFilepathIsAudioFile, groupFileItemsIntoLibraryItemDirs, isMediaFile } from './scandir'
import { ScanResult } from './types'

/** What `ScanService` gives to a batch. */
export interface BatchRunner {
  /** After the scans and batches of this library that were there before. */
  oneLibraryAtATime: OneAtATime
  scanItem(libraryItemId: string, details: UpdatedItemDetails | null): Promise<number>
  isStopped(): boolean
  /** Resolves at the shutdown. */
  stopping: Promise<void>
}

const FAILED = { text: 'Failed', key: 'MessageTaskFailed' }

/** The files by the folder of their item, relative to it. A media file in the library folder has its name in place of the list. */
type ItemGroups = Map<string, string[]>
const isSingleMediaFile = (itemDir: string, names: string[]): boolean => (names as unknown) === itemDir

export class FilesChangedScanner {
  constructor(
    private readonly sc: ScanContext,
    private readonly items: LibraryItemScanner,
    private readonly runner: BatchRunner
  ) {}

  /** Never rejects, and always ends the task: an open one blocks every restore. */
  async scan(updates: PendingFileUpdate[], task: TaskHandle): Promise<void> {
    const results = { added: 0, updated: 0, removed: 0 }
    let isFailed = false
    const folders = [...Map.groupBy(updates, (update) => update.folderId).values()].map(async (folderUpdates) => {
      try {
        await this.runner.oneLibraryAtATime(folderUpdates[0]!.libraryId, () => this.scanFolder(folderUpdates, results))
      } catch (error) {
        isFailed = true
        logger.error('[LibraryScanner] Failed to scan changed files', error)
      }
    })
    await Promise.race([Promise.all(folders), this.runner.stopping])
    if (this.runner.isStopped()) {
      isFailed = true
      logger.warn('[LibraryScanner] The server is stopping - changed files may not have been scanned')
    }

    const counts = [results.added && `${results.added} added`, results.updated && `${results.updated} updated`, results.removed && `${results.removed} missing`].filter(Boolean)
    task.data.scanResults = { ...results, text: counts.join(', ') || 'No changes needed', elapsed: Date.now() - task.toJSON().startedAt }
    if (isFailed) task.setFailed(FAILED)
    else task.setFinished(null, true)
    this.sc.ctx.ports().tasks.taskFinished(task)
  }

  private async scanFolder(updates: PendingFileUpdate[], results: { added: number; updated: number; removed: number }): Promise<void> {
    if (this.runner.isStopped()) return
    const { ctx } = this.sc
    const { libraryId, folderId } = updates[0]!
    const library = await ctx.libraries.findByIdWithFolders(libraryId)
    const folder = library?.folders.find(({ id }) => id === folderId)
    if (!library || !folder) {
      logger.error(`[LibraryScanner] Library "${libraryId}" not found in files changed ${libraryId}`)
      return
    }
    const mediaType = library.mediaType as 'book' | 'podcast'
    const audiobooksOnly = !!library.settings?.audiobooksOnly
    const isMedia = (path: string) => isMediaFile(mediaType, extname(path), audiobooksOnly)
    // A Map: a folder can be called `__proto__`.
    const group = (files: FilePathItem[]): ItemGroups => {
      // The first file makes the group. As in a library scan that is the least deep one with media, not the first reported or a cover beside several books.
      const sorted = files.toSorted((a, b) => Number(isMedia(b.path)) - Number(isMedia(a.path)) || a.deep - b.deep)
      return new Map(Object.entries(groupFileItemsIntoLibraryItemDirs(mediaType, sorted, audiobooksOnly, true)))
    }
    const groups = group(updates.map(getFilePathItemFromFileUpdate))
    if (!groups.size) {
      logger.info(`[LibraryScanner] No important changes to scan for in folder "${folderId}"`)
      return
    }
    // Finds existing authors and series.
    await ctx.deps().areas.libraries.stats.getFilterData(library.mediaType!, library.id)

    await this.splitParentGroups(groups, folder, group)
    /** One bad item never ends the batch. */
    const scan = async (path: string, run: () => Promise<number>) => {
      try {
        const result = await run()
        if (result === ScanResult.ADDED) results.added++
        else if (result === ScanResult.UPDATED) results.updated++
        else if (result === ScanResult.REMOVED) results.removed++
      } catch (error) {
        logger.error(`[LibraryScanner] Failed to scan "${path}" - skipping it`, error)
      }
    }
    // A group without media last: it can be a cover beside new books, which have to be items by then. The object lists `1984` before `1984/Book`.
    const hasMedia = ([itemDir, names]: [string, string[]]) => Number(isSingleMediaFile(itemDir, names) || names.some(isMedia))
    for (const [itemDir, names] of [...groups].sort((a, b) => hasMedia(b) - hasMedia(a))) {
      if (this.runner.isStopped()) return
      const keepers: StoredItem[] = []
      await scan(join(folder.path!, itemDir), () => this.scanItemDir(library, folder, itemDir, names, keepers))
      // The watcher reports only the new path of a moved file, so the item it came from is not in the batch.
      for (const { id, path } of keepers) await scan(path!, () => this.scanKnownItem(id, null))
    }
    await ctx.filterData.resetLibraryIssuesFilterData(library.id)
  }

  /**
   * A file in a folder above items, a cover beside an author's books or a file moved out of a book, makes one group of all that changed
   * below that folder. Instead, the files in each of its folders are grouped on their own, and those directly in it are ignored.
   */
  private async splitParentGroups(groups: ItemGroups, folder: LibraryFolderRow, group: (files: FilePathItem[]) => ItemGroups): Promise<void> {
    const todo = [...groups] // grows: a new group can be such a parent too
    for (const [itemDir, names] of todo) {
      if (isSingleMediaFile(itemDir, names)) continue
      const nested = names.filter((name) => name.includes('/'))
      if (!nested.length) continue
      const childPath = await this.findPathBelow(join(folder.path!, itemDir))
      if (!childPath) continue
      groups.delete(itemDir)
      for (const [name, namesBelow] of Map.groupBy(nested, (name) => name.split('/')[0]!)) {
        const files = namesBelow.map((name) => getFilePathItemFromFileUpdate({ path: join(folder.path!, itemDir, name), relPath: `${itemDir}/${name}` }))
        let below = group(files)
        // No media or metadata, or a folder called `CD 1`, which would count as part of `itemDir`.
        if (!below.size || below.has(itemDir)) below = new Map([[`${itemDir}/${name}`, namesBelow.map((path) => path.slice(name.length + 1))]])
        for (const [dir, dirNames] of below) {
          const all = [...(groups.get(dir) ?? []), ...dirNames]
          groups.set(dir, all)
          todo.push([dir, all])
        }
      }
      logger.warn(`[LibraryScanner] Some files were modified in a parent directory of a library item "${childPath}" - ignoring`)
    }
  }

  /** The path of an item in a folder below `path`. */
  private async findPathBelow(path: string): Promise<string | null> {
    const folder = `${path}/`
    const [item] = await this.sc.ctx.db.select({ path: libraryItems.path }).from(libraryItems).where(sql`substr(${libraryItems.path}, 1, length(${folder})) = ${folder}`).limit(1)
    return item?.path ?? null
  }

  /** Scans the item of one folder or file, known or new. Answers a `ScanResult`. Adds the items to `keepers` that a file may have left. */
  private async scanItemDir(library: LibraryWithFolders, folder: LibraryFolderRow, itemDir: string, names: string[], keepers: StoredItem[]): Promise<number> {
    const { ctx } = this.sc
    const path = join(folder.path!, itemDir)
    const isFile = isSingleMediaFile(itemDir, names)

    const dirs = itemDir.split('/')
    const ownAndParentPaths = dirs.map((_, i) => join(folder.path!, ...dirs.slice(0, i + 1)))
    const [atPath] = await ctx.db.select({ id: libraryItems.id }).from(libraryItems).where(and(eq(libraryItems.libraryId, library.id), inArray(libraryItems.path, ownAndParentPaths))).orderBy(sql`length(${libraryItems.path}) DESC`).limit(1)
    if (atPath) return this.scanKnownItem(atPath.id, null)

    const isPathGone = await isGone(path)
    if (!isPathGone) {
      const { data } = await this.items.getLibraryItemScanData(path, library, folder, isFile)
      const { moved, keepers: found } = data ? await findMovedItem(ctx.db, library, data) : { moved: null, keepers: [] }
      keepers.push(...found)
      if (moved) {
        logger.info(`[LibraryScanner] Library item with path "${moved.path}" was found at path "${path}"`)
        return this.scanKnownItem(moved.id, { libraryFolderId: folder.id, path, relPath: itemDir, isFile })
      }
    }

    if (library.settings?.audiobooksOnly && !(isFile ? [itemDir] : names).some(checkFilepathIsAudioFile)) {
      logger.debug(`[LibraryScanner] Folder update for relative path "${itemDir}" has no audio files`)
      return ScanResult.NOTHING
    }
    if (isPathGone) {
      logger.info(`[LibraryScanner] File update group "${itemDir}" does not exist - ignoring`)
      return ScanResult.NOTHING
    }
    const childPath = await this.findPathBelow(path)
    if (childPath) {
      logger.warn(`[LibraryScanner] Files were modified in a parent directory of a library item "${childPath}" - ignoring`)
      return ScanResult.NOTHING
    }

    logger.debug(`[LibraryScanner] Folder update group must be a new item "${itemDir}" in library "${library.name}"`)
    const added = await this.items.scanPotentialNewLibraryItem(path, library, folder, isFile)
    if (!added) return ScanResult.NOTHING
    ctx.ports().realtime.libraryItemEmitter('item_added', added)
    return ScanResult.ADDED
  }

  private async scanKnownItem(id: string, details: UpdatedItemDetails | null): Promise<number> {
    const result = await this.runner.scanItem(id, details)
    if (result !== ScanResult.UPDATED) return result
    const [item] = await this.sc.ctx.db.select({ isMissing: libraryItems.isMissing }).from(libraryItems).where(eq(libraryItems.id, id))
    return item?.isMissing ? ScanResult.REMOVED : result
  }
}
