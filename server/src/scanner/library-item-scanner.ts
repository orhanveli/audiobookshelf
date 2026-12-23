// Legacy scanner/LibraryItemScanner.js: scans one library item, known or new.
import { readdir, stat } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { eq } from 'drizzle-orm'
import type { LibraryFileObject } from '../db/json-types'
import { libraryItems, type LibraryFolderRow, type LibraryItemRow } from '../db/schema'
import { LogLevel, logger } from '../lib/logger'
import type { LibraryItemExpanded } from '../services/library-items'
import type { LibraryWithFolders } from '../services/libraries'
import type { ScanContext } from './context'
import { libraryFileFromPath } from './file-objects'
import { getFileTimestampsWithIno, recurseFiles } from './file-utils'
import { loadItem, type RescanResult } from './item-updates'
import { LibraryItemScanData } from './library-item-scan-data'
import { ScanLogger, type ScanLog } from './scan-log'
import { getDataFromMediaDir } from './scandir'
import { ScanResult } from './types'

/** Where the watcher found the folder or file of an item that was renamed. */
export interface UpdatedItemDetails {
  libraryFolderId: string
  path: string
  relPath: string
  isFile: boolean
}

export interface ScannedItem {
  /** Null when the item folder or file itself could not be read. */
  data: LibraryItemScanData | null
  /** A path that could not be read, or an empty item folder, as an unmounted share leaves it: files may be missing from `data`. */
  unreadPath: string | null
}

const isGone = (path: string): Promise<boolean> =>
  stat(path).then(
    () => false,
    (error: NodeJS.ErrnoException) => error.code === 'ENOENT'
  )
/** False for the empty folder that a share leaves when it is not mounted. */
const holdsFiles = async (path: string): Promise<boolean> => (await readdir(path).catch(() => [])).length > 0

export class LibraryItemScanner {
  constructor(private readonly sc: ScanContext) {}

  /** Answers a `ScanResult`: NOTHING also when the item could not be read completely, and was left alone. When it rejects before the commit, the item is as it was. */
  async scanLibraryItem(libraryItemId: string, details: UpdatedItemDetails | null = null): Promise<number> {
    const { ctx } = this.sc
    const [libraryItem] = await ctx.db.select().from(libraryItems).where(eq(libraryItems.id, libraryItemId))
    if (!libraryItem) {
      logger.error(`[LibraryItemScanner] Library item not found "${libraryItemId}"`)
      return ScanResult.NOTHING
    }
    const library = await ctx.libraries.findByIdWithFolders(libraryItem.libraryId!)
    const folder = library?.folders.find(({ id }) => id === (details?.libraryFolderId ?? libraryItem.libraryFolderId))
    if (!library || !folder) {
      logger.error(`[LibraryItemScanner] Library "${libraryItem.libraryId}" not found for library item "${libraryItem.id}"`)
      return ScanResult.NOTHING
    }
    // Finds existing authors and series.
    await ctx.deps().areas.libraries.stats.getFilterData(library.mediaType!, library.id)

    const log = new ScanLogger()
    log.verbose = true
    log.setData('libraryItem', details?.relPath ?? libraryItem.relPath!)

    const scannedPath = details?.path ?? libraryItem.path!
    const { data, unreadPath } = await this.getLibraryItemScanData(scannedPath, library, folder, details?.isFile ?? !!libraryItem.isFile, libraryItem)
    if (!data || unreadPath) {
      // A renamed item is still there while one of its two paths is. An empty library folder is not mounted.
      const ownFolder = library.folders.find(({ id }) => id === libraryItem.libraryFolderId)
      const isMissing = (await isGone(scannedPath)) && (await isGone(libraryItem.path!)) && !!ownFolder && (await holdsFiles(ownFolder.path!)) && (await holdsFiles(folder.path!))
      if (isMissing) return this.setMissing(libraryItem)
      logger.warn(`[LibraryItemScanner] Library item "${libraryItem.relPath}" could not be read completely ("${unreadPath}") - nothing changed`)
      return ScanResult.NOTHING
    }

    // The rescan saves both changes in one transaction.
    const itemChanged = await data.checkLibraryItemData(libraryItem, log)
    const { libraryItem: expanded, wasUpdated, leftAlone } = await this.rescanLibraryItemMedia(libraryItem, data, library, log)
    if (leftAlone) return ScanResult.NOTHING
    if (itemChanged || wasUpdated) {
      ctx.ports().realtime.libraryItemEmitter('item_updated', expanded)
      await this.finalizeAuthorsAndSeriesFromScan(library.id, log)
      return ScanResult.UPDATED
    }
    log.addLog(LogLevel.DEBUG, `Library item is up-to-date`)
    return ScanResult.UPTODATE
  }

  /** Only marked, as a library scan does: its tracks, episodes and progress stay for when it is back. */
  private async setMissing({ id, relPath, isMissing }: LibraryItemRow): Promise<number> {
    if (isMissing) return ScanResult.UPTODATE
    logger.warn(`[LibraryItemScanner] Library item "${relPath}" is missing`)
    await this.sc.ctx.db.update(libraryItems).set({ isMissing: true, updatedAt: new Date() }).where(eq(libraryItems.id, id))
    this.sc.ctx.ports().realtime.libraryItemEmitter('item_updated', await loadItem(this.sc, id))
    return ScanResult.UPDATED
  }

  /** Emits the new book counts of authors, then removes the authors and series the scan left without books. */
  async finalizeAuthorsAndSeriesFromScan(libraryId: string, log: ScanLog): Promise<void> {
    const { books } = this.sc
    await books.emitAuthorsNumBooksUpdated(libraryId, log)
    if (log.authorsRemovedFromBooks.length) await books.checkAuthorsRemovedFromBooks(libraryId, log)
    if (log.seriesRemovedFromBooks.length) await books.checkSeriesRemovedFromBooks(libraryId, log)
  }

  /** What is on disk for one item. Files the watcher still waits for are left out, unless `existing` has them: leaving those out would remove them. */
  async getLibraryItemScanData(libraryItemPath: string, library: LibraryWithFolders, folder: LibraryFolderRow, isSingleMediaItem: boolean, existing?: LibraryItemRow): Promise<ScannedItem> {
    const { settings, ports } = this.sc.ctx
    const mediaType = library.mediaType as 'book' | 'podcast'
    const itemRelPath = libraryItemPath.replace(folder.path!, '').slice(1)

    let fileItems = [{ fullpath: libraryItemPath, path: itemRelPath }]
    let itemData: Pick<LibraryItemScanData, 'path' | 'relPath' | 'mediaMetadata'> = { path: libraryItemPath, relPath: itemRelPath, mediaMetadata: { title: basename(itemRelPath, extname(itemRelPath)) } }
    let unreadPath: string | null = null
    if (!isSingleMediaItem) {
      const { files, unread } = await recurseFiles(libraryItemPath)
      fileItems = files
      itemData = getDataFromMediaDir(mediaType, folder.path!, itemRelPath, settings.serverSettings.scannerParseSubtitle)
      if (unread[0]) unreadPath = join(libraryItemPath, unread[0].path)
      else if (!files.length && !(await holdsFiles(libraryItemPath))) unreadPath = libraryItemPath
    }

    const libraryFiles: LibraryFileObject[] = []
    for (const { fullpath, path } of fileItems) {
      const file = await libraryFileFromPath(fullpath, path)
      const isKnown = existing?.libraryFiles?.some(({ ino, metadata }) => metadata.path === fullpath || ino === file.ino)
      if (!isKnown && ports().watcher.checkShouldIgnoreFilePath(fullpath)) {
        logger.info(`[LibraryItemScanner] Skipping watcher pending file "${fullpath}" during scan of library item path "${libraryItemPath}"`)
        continue
      }
      // No inode: it could not be looked up, so it was deleted or the share failed since the folder was listed.
      if (file.ino) libraryFiles.push(file)
      else unreadPath ??= fullpath
    }

    const stats = await getFileTimestampsWithIno(itemData.path)
    if (!stats) return { data: null, unreadPath: unreadPath ?? itemData.path }
    const { ino, mtimeMs, ctimeMs, birthtimeMs } = stats
    const data = new LibraryItemScanData({ libraryFolderId: folder.id, libraryId: library.id, mediaType, ino, mtimeMs, ctimeMs, birthtimeMs, ...itemData, isFile: isSingleMediaItem, libraryFiles })
    return { data, unreadPath }
  }

  /** The caller ran `data.checkLibraryItemData(existing)`; this saves those changes too. `existing` is not to be used when it rejects. */
  rescanLibraryItemMedia(existing: LibraryItemRow, data: LibraryItemScanData, library: LibraryWithFolders, log: ScanLog): Promise<RescanResult> {
    const settings = library.settings ?? {}
    return existing.mediaType === 'book' ? this.sc.books.rescanExistingBookLibraryItem(existing, data, settings, log) : this.sc.podcasts.rescanExistingPodcastLibraryItem(existing, data, settings, log)
  }

  async scanNewLibraryItem(data: LibraryItemScanData, library: LibraryWithFolders, log: ScanLog): Promise<LibraryItemExpanded | null> {
    const settings = library.settings ?? {}
    const item = await (data.mediaType === 'book' ? this.sc.books.scanNewBookLibraryItem(data, settings, log) : this.sc.podcasts.scanNewPodcastLibraryItem(data, settings, log))
    if (item) log.addLog(LogLevel.INFO, `Created new library item "${item.relPath}" with id "${item.id}"`)
    return item
  }

  /** Adds the item of a folder or file the watcher found, with the files that can be read. Null when there is nothing to add. */
  async scanPotentialNewLibraryItem(libraryItemPath: string, library: LibraryWithFolders, folder: LibraryFolderRow, isSingleMediaItem: boolean): Promise<LibraryItemExpanded | null> {
    const { data } = await this.getLibraryItemScanData(libraryItemPath, library, folder, isSingleMediaItem)
    if (!data?.libraryFiles.length) {
      logger.info(`[LibraryItemScanner] Library item at path "${libraryItemPath}" has no files - ignoring`)
      return null
    }
    const log = new ScanLogger()
    log.verbose = true
    log.setData('libraryItem', data.relPath)
    const item = await this.scanNewLibraryItem(data, library, log)
    // A library scan does this at its end; here there is none.
    await this.sc.books.emitAuthorsNumBooksUpdated(library.id, log)
    return item
  }
}
