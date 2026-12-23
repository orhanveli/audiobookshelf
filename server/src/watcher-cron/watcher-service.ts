import type { BackgroundService } from '../background'
import type { LibraryFolderRow } from '../db/schema'
import { getFileMTimeMs, shouldIgnoreFile } from '../lib/file-ignore'
import { logger } from '../lib/logger'
import { isSameOrSubPath } from '../lib/upload-path'
import Watcher, { type WatcherOptions } from '../lib/watcher'
import type { PendingFileUpdate, TaskHandle, WatcherPort } from '../ports'
import type { PortContext } from '../ports/context'
import type { LibraryWithFolders } from '../services/libraries'

export type CreateWatcher = (paths: string[], options: WatcherOptions) => Watcher

interface LibraryWatcher {
  id: string
  name: string | null
  folders: LibraryFolderRow[]
  paths: string[]
  watcher: Watcher
}

type Timer = ReturnType<typeof setTimeout>

/**
 * Legacy `Watcher.js`: watches the library folders and hands changed files to the scanner in batches. Legacy's `filePathToPOSIX`
 * calls are left out: they change nothing on Linux.
 */
export class WatcherService implements WatcherPort, BackgroundService {
  /** Legacy's delays; fields so tests can shorten them. */
  pendingDelay = 10_000
  fileAddPollMs = 3000
  ignoreRemovalDelayMs = 5000

  private libraryWatchers: LibraryWatcher[] = []
  private pendingFileUpdates: PendingFileUpdate[] = []
  private pendingTimeout: Timer | undefined
  private pendingTask: TaskHandle | null = null
  private readonly filesBeingAdded = new Set<string>()
  private readonly ignoreFilePathsDownloading = new Set<string>()
  private ignoreDirs: string[] = []
  private pendingDirsToRemoveFromIgnore: string[] = []
  private removeFromIgnoreTimer: Timer | undefined
  private disabled = false
  /** Every armed timer, for `stop()`. */
  private readonly timers = new Set<Timer>()
  private stopped = false

  constructor(
    private readonly ctx: PortContext,
    private readonly createWatcher: CreateWatcher = (paths, options) => new Watcher(paths, options)
  ) {}

  /** Legacy `Server.init` (`Server.js:212-217`). */
  async start(): Promise<void> {
    if (this.ctx.settings.serverSettings.scannerDisableWatcher) {
      logger.info(`[Server] Watcher is disabled`)
      this.disabled = true
      return
    }
    for (const library of await this.ctx.libraries.getAllWithFolders()) {
      if (!library.settings?.disableWatcher) this.buildLibraryWatcher(library)
    }
  }

  /** Legacy `close()` and its `Server.stop` log line. HTTP requests and downloads can still call in afterwards: nothing is armed or watched then. */
  async stop(): Promise<void> {
    this.stopped = true
    for (const timer of this.timers) clearTimeout(timer)
    this.timers.clear()
    for (const lib of this.libraryWatchers) lib.watcher.close()
    logger.info('[Server] Watcher Closed')
  }

  private setTimer(fn: () => void, ms: number): Timer | undefined {
    if (this.stopped) return undefined
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      fn()
    }, ms)
    this.timers.add(timer)
    return timer
  }

  private clearTimer(timer: Timer | undefined): void {
    if (!timer) return
    clearTimeout(timer)
    this.timers.delete(timer)
  }

  private buildLibraryWatcher(library: LibraryWithFolders): void {
    if (this.stopped) return
    if (this.libraryWatchers.some((w) => w.id === library.id)) {
      logger.warn('[Watcher] Already watching library', library.name)
      return
    }
    logger.info(`[Watcher] Initializing watcher for "${library.name}".`)

    const folderPaths = library.folders.map((f) => f.path!)
    for (const path of folderPaths) logger.debug(`[Watcher] Init watcher for library folder path "${path}"`)
    const watcher = this.createWatcher(folderPaths, {
      ignored: /(^|[\/\\])\../, // no effect: the library reads `ignore`; `shouldIgnoreFile` drops dotfiles (porting/watcher-cron.md)
      renameDetection: true,
      renameTimeout: 2000,
      recursive: true,
      ignoreInitial: true,
      persistent: true
    })
    watcher
      .on('add', (path) => this.onFileAdded(library.id, path))
      .on('unlink', (path) => this.onFileRemoved(library.id, path))
      .on('rename', (path, pathNext) => this.onFileRename(library.id, path, pathNext))
      .on('error', (error) => logger.error(`[Watcher] ${error}`))
      .on('ready', () => logger.info(`[Watcher] "${library.name}" Ready`))
      .on('close', () => logger.debug(`[Watcher] "${library.name}" Closed`))

    this.libraryWatchers.push({ id: library.id, name: library.name, folders: library.folders, paths: folderPaths, watcher })
  }

  private closeLibraryWatcher(libwatcher: LibraryWatcher): void {
    libwatcher.watcher.close()
    this.libraryWatchers = this.libraryWatchers.filter((lw) => lw.id !== libwatcher.id)
  }

  addLibrary(library: LibraryWithFolders): void {
    if (this.disabled || library.settings?.disableWatcher) return
    this.buildLibraryWatcher(library)
  }

  updateLibrary(library: LibraryWithFolders): void {
    if (this.disabled) return

    const libwatcher = this.libraryWatchers.find((lw) => lw.id === library.id)
    if (libwatcher) {
      if (library.settings?.disableWatcher) {
        logger.info(`[Watcher] updateLibrary: Library "${library.name}" watcher disabled`)
        this.closeLibraryWatcher(libwatcher)
        return
      }

      libwatcher.name = library.name

      // If any folder paths were added or removed then re-init watcher
      const folderPaths = library.folders.map((f) => f.path!)
      if (folderPaths.some((path) => !libwatcher.paths.includes(path)) || libwatcher.paths.some((path) => !folderPaths.includes(path))) {
        logger.info(`[Watcher] Re-Initializing watcher for "${library.name}".`)
        this.closeLibraryWatcher(libwatcher)
        this.buildLibraryWatcher(library)
      }
    } else if (!library.settings?.disableWatcher) {
      logger.info(`[Watcher] updateLibrary: Library "${library.name}" watcher enabled - initializing`)
      this.buildLibraryWatcher(library)
    }
  }

  removeLibrary(library: LibraryWithFolders): void {
    if (this.disabled) return
    const libwatcher = this.libraryWatchers.find((lw) => lw.id === library.id)
    if (libwatcher) {
      logger.info(`[Watcher] Removed watcher for "${library.name}"`)
      this.closeLibraryWatcher(libwatcher)
    } else {
      logger.error(`[Watcher] Library watcher not found for "${library.name}"`)
    }
  }

  onFileAdded(libraryId: string, path: string): void {
    if (this.checkShouldIgnorePath(path)) return
    logger.debug('[Watcher] File Added', path)
    if (!this.addFileUpdate(libraryId, path, 'added')) return

    if (!this.filesBeingAdded.has(path)) {
      this.filesBeingAdded.add(path)
      void this.waitForFileToAdd(path)
    }
  }

  onFileRemoved(libraryId: string, path: string): void {
    if (this.checkShouldIgnorePath(path)) return
    logger.debug('[Watcher] File Removed', path)
    this.addFileUpdate(libraryId, path, 'deleted')
  }

  onFileRename(libraryId: string, pathFrom: string, pathTo: string): void {
    if (this.checkShouldIgnorePath(pathTo)) return
    logger.debug(`[Watcher] Rename ${pathFrom} => ${pathTo}`)
    this.addFileUpdate(libraryId, pathTo, 'renamed')
  }

  /** Polls the mtime of an added file (every 3 s) until it no longer changes; gives up after 200 polls (600 s). */
  private async waitForFileToAdd(path: string, lastMTimeMs = 0, loop = 0): Promise<void> {
    if (loop >= 200) {
      logger.warn(`[Watcher] Waiting to add file at "${path}" timeout (loop ${loop}) - bailing`)
      this.pendingFileUpdates = this.pendingFileUpdates.filter((pfu) => pfu.path !== path)
      this.filesBeingAdded.delete(path)
      return
    }

    const mtimeMs = await getFileMTimeMs(path)
    if (mtimeMs === lastMTimeMs) {
      if (lastMTimeMs) logger.debug(`[Watcher] File finished adding at "${path}"`)
      this.filesBeingAdded.delete(path)
      return
    }
    if (loop % 5 === 0) logger.debug(`[Watcher] Waiting to add file at "${path}". mtimeMs=${mtimeMs} lastMTimeMs=${lastMTimeMs} (loop ${loop})`)
    this.setTimer(() => void this.waitForFileToAdd(path, mtimeMs, loop + 1), this.fileAddPollMs)
  }

  /** Queues a file update; false when it was not queued. */
  private addFileUpdate(libraryId: string, path: string, type: PendingFileUpdate['type']): boolean {
    if (this.stopped) return false // no batch would ever finish the task
    if (this.isPending(path)) return false

    const libwatcher = this.libraryWatchers.find((lw) => lw.id === libraryId)
    if (!libwatcher) {
      logger.error(`[Watcher] Invalid library id from watcher ${libraryId}`)
      return false
    }

    const folder = libwatcher.folders.find((f) => isSameOrSubPath(f.path!, path))
    if (!folder) {
      logger.error(`[Watcher] New file folder not found in library "${libwatcher.name}" with path "${path}"`)
      return false
    }

    const relPath = path.replace(folder.path!, '')

    // Ignored extensions or directories, such as dotfiles and hidden directories
    const shouldIgnore = shouldIgnoreFile(relPath)
    if (shouldIgnore) {
      logger.debug(`[Watcher] Ignoring ${shouldIgnore} - "${relPath}"`)
      return false
    }

    logger.debug(`[Watcher] Modified file in library "${libwatcher.name}" and folder "${folder.id}" with relPath "${relPath}"`)

    this.pendingTask ??= this.ctx.ports().tasks.createAndAddTask(
      'watcher-scan',
      { text: `Scanning file changes in "${libwatcher.name}"`, key: 'MessageTaskScanningFileChanges', subs: [libwatcher.name!] },
      null,
      true,
      { libraryId, libraryName: libwatcher.name }
    )
    this.pendingFileUpdates.push({ path, relPath, folderId: folder.id, libraryId, type })

    this.handlePendingFileUpdatesTimeout()
    return true
  }

  /** Hands the batch to the scanner once `pendingDelay` passed without a new event; starts over while files are still being copied. */
  private handlePendingFileUpdatesTimeout(): void {
    this.clearTimer(this.pendingTimeout)
    this.pendingTimeout = this.setTimer(() => {
      if (this.pendingFileUpdates.some((pfu) => this.filesBeingAdded.has(pfu.path))) {
        logger.debug(`[Watcher] Still waiting for pending files "${[...this.filesBeingAdded].join(', ')}"`)
        this.handlePendingFileUpdatesTimeout()
        return
      }

      const task = this.pendingTask
      const updates = this.pendingFileUpdates
      this.pendingTask = null
      this.pendingFileUpdates = []
      this.filesBeingAdded.clear()
      if (!task) return // never: the timer is armed only after the task is created

      if (updates.length) {
        void this.scanFilesChanged(updates, task)
      } else {
        task.setFinished({ text: 'No files to scan', key: 'MessageTaskNoFilesToScan' })
        this.ctx.ports().tasks.taskFinished(task)
      }
    }, this.pendingDelay)
  }

  /** Legacy leaves a failed scan unhandled, which exits the process: file names must not be able to do that. The task fails with a fixed text, the error goes to the log only (porting/watcher-cron.md). */
  private async scanFilesChanged(updates: PendingFileUpdate[], task: TaskHandle): Promise<void> {
    try {
      await this.ctx.ports().scan.scanFilesChanged(updates, task)
    } catch (error) {
      logger.error('[Watcher] Failed to scan changed files', error)
      if (task.toJSON().isFinished) return
      task.setFailed({ text: 'Failed', key: 'MessageTaskFailed' })
      this.ctx.ports().tasks.taskFinished(task)
    }
  }

  private isPending(path: string): boolean {
    return this.pendingFileUpdates.some((pfu) => pfu.path === path)
  }

  private checkShouldIgnorePath(path: string): boolean {
    return this.ignoreDirs.some((dir) => isSameOrSubPath(dir, path))
  }

  /** For the item scanner: a podcast episode that is downloading, or a file pending in the watcher. */
  checkShouldIgnoreFilePath(path: string): boolean {
    return this.isPending(path) || this.ignoreFilePathsDownloading.has(path)
  }

  ignoreDownloadingPath(path: string): void {
    this.ignoreFilePathsDownloading.add(path)
  }

  unignoreDownloadingPath(path: string): void {
    this.ignoreFilePathsDownloading.delete(path)
  }

  private cleanDirPath(path: string): string {
    return path.endsWith('/') ? path.slice(0, -1) : path
  }

  addIgnoreDir(path: string): void {
    path = this.cleanDirPath(path)
    this.pendingDirsToRemoveFromIgnore = this.pendingDirsToRemoveFromIgnore.filter((p) => p !== path)
    if (this.ignoreDirs.includes(path)) return
    logger.debug(`[Watcher] addIgnoreDir: Ignoring directory "${path}"`)
    this.ignoreDirs.push(path)
  }

  /** The watcher may report a downloaded episode late, so the dir stays ignored for 5 more seconds. */
  removeIgnoreDir(path: string): void {
    path = this.cleanDirPath(path)
    if (!this.ignoreDirs.includes(path)) {
      logger.debug(`[Watcher] removeIgnoreDir: Path is not being ignored "${path}"`)
      return
    }

    if (!this.pendingDirsToRemoveFromIgnore.includes(path)) this.pendingDirsToRemoveFromIgnore.push(path)

    // One timer for all dirs, as legacy: a second dir within the delay leaves the first one ignored (porting/watcher-cron.md).
    this.clearTimer(this.removeFromIgnoreTimer)
    this.removeFromIgnoreTimer = this.setTimer(() => {
      if (!this.pendingDirsToRemoveFromIgnore.includes(path)) return
      this.pendingDirsToRemoveFromIgnore = this.pendingDirsToRemoveFromIgnore.filter((p) => p !== path)
      logger.debug(`[Watcher] removeIgnoreDir: No longer ignoring directory "${path}"`)
      this.ignoreDirs = this.ignoreDirs.filter((p) => p !== path)
    }, this.ignoreRemovalDelayMs)
  }
}
