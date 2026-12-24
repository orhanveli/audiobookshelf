// Legacy scanner/LibraryScanner.js: scans the folders of a library and brings its items up to date.
import { basename, extname, join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { eq, sql } from 'drizzle-orm'
import { books, libraries, libraryItems, type LibraryFolderRow, type LibraryItemRow } from '../db/schema'
import { LogLevel, logger } from '../lib/logger'
import { removeOldPartials } from '../lib/partial-files'
import { defaultLibrarySettings } from '../services/libraries/writes'
import type { LibraryWithFolders } from '../services/libraries'
import type { LibraryItemExpanded } from '../services/library-items'
import { SERVER_VERSION } from '../version'
import type { ScanContext } from './context'
import { getFileTimestampsWithIno, holdsFiles, isGone, recurseFiles } from './file-utils'
import { matchItems, type StoredItem } from './item-matching'
import { loadItem, scannedColumns } from './item-updates'
import { LibraryItemScanData } from './library-item-scan-data'
import type { LibraryItemScanner } from './library-item-scanner'
import { LibraryScan } from './scan-log'
import { buildLibraryFile, getDataFromMediaDir, groupFileItemsIntoLibraryItemDirs } from './scandir'

/** Runs `scan` when no other scan of this library item, or library, runs. */
export type OneAtATime = <T>(id: string, scan: () => Promise<T>) => Promise<T>

interface FolderScan {
  items: LibraryItemScanData[]
  /** Full paths that could not be read: nothing is known about what is at or below them. */
  unread: string[]
  /** Nothing in it at all, as an unmounted share leaves it. */
  isEmpty: boolean
}

class UnreadFolderError extends Error {}

const CHUNK = 10
const CANCELED = { text: 'Task canceled by user', key: 'MessageTaskCanceledByUser' }
const FAILED = { text: 'Failed', key: 'MessageTaskFailed' }
/** Every user gets the task, so the path is only in the log. No key: the clients show the text. */
const FOLDER_UNREAD = { text: 'A folder of this library could not be read. Nothing was changed. See the server log.', key: '' }

const isAtOrBelow = (path: string, folder: string): boolean => path === folder || path.startsWith(folder + '/')
const label = (title: string | null | undefined, path: string | null): string => (title && path ? `"${title}" at "${path}"` : `"${path || title || 'unknown item'}"`)

export class LibraryScanner {
  /** Ids of the libraries with a scan or a match-all. */
  private readonly scanning = new Set<string>()
  private readonly canceled = new Set<string>()

  constructor(
    private readonly sc: ScanContext,
    private readonly items: LibraryItemScanner,
    private readonly oneAtATime: OneAtATime,
    private readonly oneLibraryAtATime: OneAtATime
  ) {}

  isScanning(libraryId: string): boolean {
    return this.scanning.has(libraryId)
  }

  addScanning(libraryId: string): void {
    this.scanning.add(libraryId)
  }

  removeScanning(libraryId: string): void {
    this.canceled.delete(libraryId)
    this.scanning.delete(libraryId)
  }

  isScanCanceled(libraryId: string): boolean {
    return this.canceled.has(libraryId)
  }

  setCancelLibraryScan(libraryId: string): void {
    if (this.scanning.has(libraryId)) this.canceled.add(libraryId)
  }

  cancelAll(): void {
    for (const libraryId of this.scanning) this.canceled.add(libraryId)
  }

  /** Never rejects because of the scan: a failure is logged and ends its task. */
  async scan(library: LibraryWithFolders, forceRescan: boolean): Promise<void> {
    const { ctx } = this.sc
    if (this.isScanning(library.id)) {
      logger.error(`[LibraryScanner] Already scanning ${library.id}`)
      return
    }
    if (!library.folders.length) {
      logger.warn(`[LibraryScanner] Library has no folders to scan "${library.name}"`)
      return
    }

    const isBook = library.mediaType === 'book'
    const metadataPrecedence = library.settings?.metadataPrecedence || defaultLibrarySettings('book').metadataPrecedence!
    const extraData = (library.extraData ?? {}) as { lastScanMetadataPrecedence?: string[] }
    const lastPrecedence = (extraData.lastScanMetadataPrecedence ?? []).join()
    if (isBook && metadataPrecedence.join() !== lastPrecedence) {
      logger.info(`[LibraryScanner] Library metadata precedence changed since last scan. From [${lastPrecedence || 'Unset'}] to [${metadataPrecedence.join()}]`)
      forceRescan = true
    }

    const scan = new LibraryScan()
    scan.setData(library)
    scan.verbose = true
    this.addScanning(library.id)
    const { tasks } = ctx.ports()
    const title = { text: `Scanning "${library.name}" library`, key: 'MessageTaskScanningLibrary', subs: [library.name ?? ''] }
    const task = tasks.createAndAddTask('library-scan', title, null, true, { libraryId: library.id, libraryName: library.name, libraryMediaType: library.mediaType })
    logger.info(`[LibraryScanner] Starting${forceRescan ? ' (forced)' : ''} library scan ${scan.id} for ${library.name}`)

    try {
      // A watcher batch may be adding an item.
      const canceled = await this.oneLibraryAtATime(library.id, () => this.scanLibrary(scan, forceRescan))
      scan.setComplete()
      logger.info(`[LibraryScanner] Library scan "${scan.id}" ${canceled ? 'canceled after' : 'completed in'} ${scan.elapsedTimestamp} | ${scan.resultStats}`)
      if (!canceled) {
        const now = new Date()
        await ctx.db
          .update(libraries)
          .set({ lastScan: now, lastScanVersion: SERVER_VERSION, updatedAt: now, ...(isBook && { extraData: { ...extraData, lastScanMetadataPrecedence: metadataPrecedence } }) })
          .where(eq(libraries.id, library.id))
      }
      task.data.scanResults = scan.scanResults
      if (canceled) task.setFinished(CANCELED)
      else task.setFinished(null, true)
    } catch (error) {
      scan.setComplete()
      logger.error(`[LibraryScanner] Library scan ${scan.id} failed after ${scan.elapsedTimestamp} | ${scan.resultStats}.`, error)
      task.data.scanResults = scan.scanResults
      task.setFailed(error instanceof UnreadFolderError ? FOLDER_UNREAD : FAILED)
    }

    this.removeScanning(library.id)
    tasks.taskFinished(task)
    await scan.saveLog(ctx.config.metadataPath).catch((error) => logger.error(`[LibraryScanner] Failed to save the log of library scan ${scan.id}`, error))
  }

  /** True when it was canceled. */
  private async scanLibrary(scan: LibraryScan, forceRescan: boolean): Promise<boolean> {
    const { ctx } = this.sc
    const { library } = scan
    // Finds existing authors and series.
    await ctx.deps().areas.libraries.stats.getFilterData(library.mediaType!, library.id)

    // Read before the folders are listed, so that an item added meanwhile is not taken for a missing one.
    // Without the file lists: a whole library of them would block the server while it is parsed.
    const { id, path, ino, isFile, title, libraryFolderId } = libraryItems
    const stored = await ctx.db.select({ id, path, ino, isFile, title, libraryFolderId }).from(libraryItems).where(eq(libraryItems.libraryId, library.id)).orderBy(sql`${libraryItems}.rowid`)

    const found = new Set<LibraryItemScanData>()
    const unread: string[] = []
    const notMounted = new Set<string>()
    for (const folder of library.folders) {
      const result = await this.scanFolder(library, folder)
      scan.addLog(LogLevel.INFO, `${result.items.length} item data found in folder "${folder.path}"`)
      for (const data of result.items) found.add(data)
      unread.push(...result.unread)
      if (!result.isEmpty || !stored.some((item) => item.libraryFolderId === folder.id)) continue
      notMounted.add(folder.id)
      logger.warn(`[LibraryScanner] Library folder "${folder.path}" is empty, probably because it is not mounted - its items are left as they are`)
    }
    if (this.shouldCancel(scan)) return true

    const matches = await matchItems(ctx.db, stored, found, scan, () => this.isScanCanceled(library.id))
    if (this.shouldCancel(scan)) return true

    const isUnread = (path: string | null) => !!path && unread.some((other) => isAtOrBelow(path, other) || isAtOrBelow(other, path))
    const leftAlone: string[] = []
    let changed: LibraryItemExpanded[] = []
    const emit = (event: 'items_updated' | 'items_added', atLeast: number) => {
      if (changed.length < atLeast) return
      ctx.ports().realtime.libraryItemsEmitter(event, changed)
      changed = []
    }

    for (const item of stored) {
      const data = matches.get(item.id)
      if (isUnread(item.path) || (data && isUnread(data.path))) {
        logger.warn(`[LibraryScanner] Library item ${label(item.title, item.path)} could not be read completely - left as it is`)
        leftAlone.push(item.path!)
      } else if (data || !notMounted.has(item.libraryFolderId!)) {
        await this.skipOnError(scan, label(item.title, item.path), async () => {
          const libraryItem = await this.oneAtATime(item.id, () => this.updateItem(scan, item, data, forceRescan))
          if (libraryItem) changed.push(libraryItem)
        })
      }
      emit('items_updated', CHUNK)
      await setImmediate() // lets requests through: the database calls are synchronous
      if (this.shouldCancel(scan)) return true
    }
    emit('items_updated', 1)

    const added = await ctx.db.select({ path }).from(libraryItems).where(eq(libraryItems.libraryId, library.id))
    const storedPaths = new Set(added.map((item) => item.path))
    for (const data of found) {
      // Added by the watcher or the API since the scan started.
      if (storedPaths.has(data.path)) continue
      // Its files belong to an item that could not be read completely.
      if (leftAlone.some((path) => isAtOrBelow(data.path, path))) continue
      await this.skipOnError(scan, label(data.mediaMetadata.title, data.path), async () => {
        const libraryItem = await this.items.scanNewLibraryItem(data, library, scan)
        if (!libraryItem) return
        changed.push(libraryItem)
        scan.resultsAdded++
      })
      emit('items_added', CHUNK)
      await setImmediate()
      if (this.shouldCancel(scan)) return true
    }
    emit('items_added', 1)

    await this.items.finalizeAuthorsAndSeriesFromScan(library.id, scan)
    scan.addLog(LogLevel.INFO, `Scan completed. ${scan.resultStats}`)
    return false
  }

  private shouldCancel(scan: LibraryScan): boolean {
    if (!this.isScanCanceled(scan.library.id)) return false
    scan.addLog(LogLevel.INFO, `Scan canceled. ${scan.resultStats}`)
    return true
  }

  /** One bad item never ends the scan. It is as it was, so the next scan tries again. Rejects when the library was deleted. */
  private async skipOnError(scan: LibraryScan, item: string, run: () => Promise<void>): Promise<void> {
    try {
      await run()
    } catch (error) {
      const { id, name } = scan.library
      const isDeleted = await this.sc.ctx.db.select({ id: libraries.id }).from(libraries).where(eq(libraries.id, id)).then((rows) => !rows.length, () => false)
      if (isDeleted) throw new Error(`Library "${name}" was deleted during its scan`, { cause: error })
      logger.error(`[LibraryScanner] Failed to scan ${item} - skipping it`, error)
      scan.addLog(LogLevel.ERROR, `Failed to scan ${item} - skipping it`, error)
    }
  }

  /** Brings one known item up to date with what was found of it, if anything. Answers it when clients have to know. */
  private async updateItem(scan: LibraryScan, { id, path }: StoredItem, data: LibraryItemScanData | undefined, forceRescan: boolean): Promise<LibraryItemExpanded | null> {
    const { ctx } = this.sc
    const [row] = await ctx.db.select({ item: libraryItems, audioFiles: books.audioFiles, ebookFile: books.ebookFile }).from(libraryItems).leftJoin(books, eq(books.id, libraryItems.mediaId)).where(eq(libraryItems.id, id))
    // Deleted, or moved by another scan, since the scan started.
    if (!row || row.item.path !== path) return null
    const existing = row.item
    if (!data) return this.setMissing(scan, existing)

    const itemChanged = await data.checkLibraryItemData(existing, scan)
    // Episodes would take a query for each podcast: a forced scan or one of the podcast repairs those.
    const isStale = existing.mediaType === 'book' && (data.hasStaleAudioFiles(row.audioFiles ?? []) || data.hasStaleEbookFile(row.ebookFile))
    if (forceRescan || isStale || data.hasLibraryFileChanges || data.hasPathChange) {
      const { libraryItem, wasUpdated, leftAlone } = await this.items.rescanLibraryItemMedia(existing, data, scan.library, scan)
      if (leftAlone) return null
      if (!forceRescan || wasUpdated) {
        scan.resultsUpdated++
        return libraryItem
      }
    } else if (itemChanged) {
      await ctx.db.update(libraryItems).set({ ...scannedColumns(existing), updatedAt: new Date() }).where(eq(libraryItems.id, id))
      scan.resultsUpdated++
      return loadItem(this.sc, id)
    }
    scan.addLog(LogLevel.DEBUG, `Library item "${existing.relPath}" is up-to-date`)
    return null
  }

  private async setMissing(scan: LibraryScan, { id, path, relPath, ino, mediaType, isMissing }: LibraryItemRow): Promise<LibraryItemExpanded | null> {
    const { ctx } = this.sc
    // A podcast can have no episodes and still be valid.
    if (mediaType === 'podcast' && !(await isGone(path!))) {
      scan.addLog(LogLevel.INFO, `Library item "${relPath}" folder exists but has no episodes`)
      return null
    }
    scan.addLog(LogLevel.WARN, `Library Item "${path}" (inode: ${ino}) is missing`)
    if (isMissing) {
      scan.resultsMissing++
      return null
    }
    const item = await ctx.libraryItems.getExpandedById(id)
    const now = new Date()
    await ctx.db.update(libraryItems).set({ isMissing: true, lastScan: now, lastScanVersion: SERVER_VERSION, updatedAt: now }).where(eq(libraryItems.id, id))
    scan.resultsMissing++
    // As legacy, the event has the last scan before this one.
    return item && { ...item, isMissing: true, updatedAt: now }
  }

  /** What is on disk in one folder of the library. Rejects when the folder itself cannot be read. */
  private async scanFolder(library: LibraryWithFolders, folder: LibraryFolderRow): Promise<FolderScan> {
    const mediaType = library.mediaType as 'book' | 'podcast'
    const folderPath = folder.path!
    const { files, unread, listed } = await recurseFiles(folderPath)
    const rootError = unread.find(({ path }) => !path)?.error
    if (rootError) throw new UnreadFolderError(`Library folder "${folderPath}" could not be read`, { cause: rootError })

    const result: FolderScan = { items: [], unread: unread.map(({ path }) => join(folderPath, path)), isEmpty: !files.length && !unread.length && !(await holdsFiles(folderPath)) }
    await removeOldPartials(listed)
    const groups = Object.entries(groupFileItemsIntoLibraryItemDirs(mediaType, files, !!library.settings?.audiobooksOnly))
    if (!groups.length) logger.error(`Root path has no media folders: ${folderPath}`)

    const { scannerParseSubtitle } = this.sc.ctx.settings.serverSettings
    for (const [relPath, names] of groups) {
      if (this.isScanCanceled(library.id)) break
      // A media file in the root is an item of its own.
      const isFile = (names as unknown) === relPath
      const itemData = isFile ? { path: join(folderPath, relPath), relPath, mediaMetadata: { title: basename(relPath, extname(relPath)) } } : getDataFromMediaDir(mediaType, folderPath, relPath, scannerParseSubtitle)
      const files = await (isFile ? buildLibraryFile(folderPath, [relPath]) : buildLibraryFile(itemData.path, names))
      const libraryFiles = files.filter((file) => file.ino)
      const stats = await getFileTimestampsWithIno(itemData.path)
      if (!stats) logger.warn(`[LibraryScanner] Library item folder "${itemData.path}" has no inode value`)
      // Deleted since the listing, or the share failed: the next scan tells.
      if (!stats || libraryFiles.length < files.length) result.unread.push(itemData.path)
      if (!stats || !libraryFiles.length) continue
      const { ino, mtimeMs, ctimeMs, birthtimeMs } = stats
      result.items.push(new LibraryItemScanData({ libraryFolderId: folder.id, libraryId: library.id, mediaType, ino, mtimeMs, ctimeMs, birthtimeMs, ...itemData, isFile, libraryFiles }))
    }
    return result
  }
}
