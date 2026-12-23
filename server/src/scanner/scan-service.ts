import { logger } from '../lib/logger'
import type { LibraryScanPort, PendingFileUpdate, TaskHandle } from '../ports'
import type { PortContext } from '../ports/context'
import type { LibraryWithFolders } from '../services/libraries'
import { createScanContext } from './context'
import { FilesChangedScanner } from './files-changed'
import { LibraryItemScanner, type UpdatedItemDetails } from './library-item-scanner'
import { LibraryScanner } from './library-scanner'
import { ScanResult } from './types'

/** Runs what it is given for one id one after the other. */
class Turns {
  /** By id: settles when the last one asked for has ended. Never rejects. */
  readonly last = new Map<string, Promise<void>>()

  run = <T>(id: string, run: () => Promise<T>): Promise<T> => {
    const result = (this.last.get(id) ?? Promise.resolve()).then(run)
    const ended = result
      .then(
        () => {},
        () => {}
      )
      .then(() => {
        if (this.last.get(id) === ended) this.last.delete(id)
      })
    this.last.set(id, ended)
    return ended.then(() => result)
  }
}

/** Legacy `LibraryItemScanner` and `LibraryScanner` behind the port. */
export class ScanService implements LibraryScanPort {
  /** How long `stop()` waits for the items being scanned, of library scans, item scans and watcher batches. The other slots that wait stop at the same time (`background.ts`), so the limits do not add up. A field so tests can shorten it. */
  stopTimeoutMs = 800
  private readonly items: LibraryItemScanner
  private readonly libraries: LibraryScanner
  private readonly batches: FilesChangedScanner
  /** Scans of one item, library scans included: at the same time, both would add a new episode. */
  private readonly itemTurns = new Turns()
  /** Library scans and watcher batches: at the same time, both would add a new item. */
  private readonly libraryTurns = new Turns()
  private readonly libraryScans = new Set<Promise<void>>()
  private stopped = false
  private readonly stopping = Promise.withResolvers<void>()

  constructor(ctx: PortContext) {
    const sc = createScanContext(ctx)
    this.items = new LibraryItemScanner(sc)
    this.libraries = new LibraryScanner(sc, this.items, this.itemTurns.run, this.libraryTurns.run)
    this.batches = new FilesChangedScanner(sc, this.items, {
      oneLibraryAtATime: this.libraryTurns.run,
      scanItem: (id, details) => this.scanLibraryItemWithDetails(id, details),
      isStopped: () => this.stopped,
      stopping: this.stopping.promise
    })
  }

  scanLibraryItem(libraryItemId: string): Promise<number> {
    return this.scanLibraryItemWithDetails(libraryItemId, null)
  }

  /** `details`: where the watcher found a renamed item. */
  scanLibraryItemWithDetails(libraryItemId: string, details: UpdatedItemDetails | null): Promise<number> {
    return this.itemTurns.run(libraryItemId, async () => {
      if (!this.stopped) return this.items.scanLibraryItem(libraryItemId, details)
      logger.warn(`[ScanService] The server is stopping - not scanning library item "${libraryItemId}"`)
      return ScanResult.NOTHING
    })
  }

  withLibraryItem<T>(libraryItemId: string, run: () => Promise<T>): Promise<T> {
    return this.itemTurns.run(libraryItemId, run)
  }

  /** Also true while one waits, while a library scan is at a known item, and in `withLibraryItem`. */
  isScanningLibraryItem(): boolean {
    return this.itemTurns.last.size > 0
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

  /** Waits for the scans and batches of its library that were there before; those of other libraries run beside it. */
  scanFilesChanged(updates: PendingFileUpdate[], task: TaskHandle): Promise<void> {
    return this.batches.scan(updates, task)
  }

  /** Shutdown: refuses new scans, cancels library scans and match-alls between items, ends watcher batches, and waits for the running scans, at most `stopTimeoutMs`. An item cut off then is as it was. */
  async stop(): Promise<void> {
    this.stopped = true
    this.stopping.resolve()
    this.libraries.cancelAll()
    const running = [...this.libraryScans, ...this.itemTurns.last.values(), ...this.libraryTurns.last.values()]
    if (!running.length) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<false>((resolve) => (timer = setTimeout(() => resolve(false), this.stopTimeoutMs)))
    const ended = await Promise.race([Promise.allSettled(running), timeout])
    clearTimeout(timer)
    if (!ended) logger.warn('[ScanService] An item is still being scanned, not waiting any longer')
  }
}
