import { logger } from '../lib/logger'
import type { LibraryScanPort, PendingFileUpdate, TaskHandle } from '../ports'
import type { PortContext } from '../ports/context'
import type { LibraryWithFolders } from '../services/libraries'
import { createScanContext } from './context'
import { LibraryItemScanner, type UpdatedItemDetails } from './library-item-scanner'
import { LibraryScanner } from './library-scanner'
import { ScanResult } from './types'

/** Legacy `LibraryItemScanner` and `LibraryScanner` behind the port. Watcher batches answer as the no-op port until SC2.3. */
export class ScanService implements LibraryScanPort {
  /** How long `stop()` waits for the items being scanned; with the 4 s of the media tools and the 5 s of the cron it stays under the shutdown's 10 s. A field so tests can shorten it. */
  stopTimeoutMs = 800
  private readonly items: LibraryItemScanner
  private readonly libraries: LibraryScanner
  /** By item id: settles when the last scan asked for has ended. Never rejects. */
  private readonly itemScans = new Map<string, Promise<void>>()
  private readonly libraryScans = new Set<Promise<void>>()
  private stopped = false

  constructor(ctx: PortContext) {
    const sc = createScanContext(ctx)
    this.items = new LibraryItemScanner(sc)
    this.libraries = new LibraryScanner(sc, this.items, (id, scan) => this.oneAtATime(id, scan))
  }

  scanLibraryItem(libraryItemId: string): Promise<number> {
    return this.scanLibraryItemWithDetails(libraryItemId, null)
  }

  /** `details`: where the watcher found a renamed item. */
  scanLibraryItemWithDetails(libraryItemId: string, details: UpdatedItemDetails | null): Promise<number> {
    return this.oneAtATime(libraryItemId, async () => {
      if (!this.stopped) return this.items.scanLibraryItem(libraryItemId, details)
      logger.warn(`[ScanService] The server is stopping - not scanning library item "${libraryItemId}"`)
      return ScanResult.NOTHING
    })
  }

  /** Scans of one item, library scans included, run one after the other: at the same time, both would add a new episode. */
  private oneAtATime<T>(libraryItemId: string, run: () => Promise<T>): Promise<T> {
    const scan = (this.itemScans.get(libraryItemId) ?? Promise.resolve()).then(run)
    const ended = scan
      .then(
        () => {},
        () => {}
      )
      .then(() => {
        if (this.itemScans.get(libraryItemId) === ended) this.itemScans.delete(libraryItemId)
      })
    this.itemScans.set(libraryItemId, ended)
    return ended.then(() => scan)
  }

  /** Also true while one waits, and while a library scan is at a known item. */
  isScanningLibraryItem(): boolean {
    return this.itemScans.size > 0
  }

  async scan(library: LibraryWithFolders, forceRescan: boolean): Promise<void> {
    if (this.stopped) {
      logger.warn(`[ScanService] The server is stopping - not scanning library "${library.name}"`)
      return
    }
    const scan = this.libraries.scan(library, forceRescan)
    this.libraryScans.add(scan)
    try {
      await scan
    } finally {
      this.libraryScans.delete(scan)
    }
  }

  isScanning(libraryId: string): boolean {
    return this.libraries.isScanning(libraryId)
  }

  addScanning(libraryId: string): void {
    this.libraries.addScanning(libraryId)
  }

  isScanCanceled(libraryId: string): boolean {
    return this.libraries.isScanCanceled(libraryId)
  }

  removeScanning(libraryId: string): void {
    this.libraries.removeScanning(libraryId)
  }

  setCancelLibraryScan(libraryId: string): void {
    this.libraries.setCancelLibraryScan(libraryId)
  }

  scanFilesChanged(_updates: PendingFileUpdate[], task: TaskHandle): Promise<void> {
    task.setFinished()
    return Promise.resolve()
  }

  /** Shutdown: refuses new scans, cancels library scans and match-alls between items, and waits for the running scans, at most `stopTimeoutMs`. An item cut off then is as it was. */
  async stop(): Promise<void> {
    this.stopped = true
    this.libraries.cancelAll()
    const running = [...this.libraryScans, ...this.itemScans.values()]
    if (!running.length) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<false>((resolve) => (timer = setTimeout(() => resolve(false), this.stopTimeoutMs)))
    const ended = await Promise.race([Promise.allSettled(running), timeout])
    clearTimeout(timer)
    if (!ended) logger.warn('[ScanService] An item is still being scanned, not waiting any longer')
  }
}
