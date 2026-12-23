import type { LibraryScanPort, PendingFileUpdate, TaskHandle } from '../ports'
import type { PortContext } from '../ports/context'
import type { LibraryWithFolders } from '../services/libraries'
import { createScanContext } from './context'
import { LibraryItemScanner, type UpdatedItemDetails } from './library-item-scanner'

/** Legacy `LibraryItemScanner` and `LibraryScanner` behind the port. Library scans and watcher batches answer as the no-op port until SC2.2 and SC2.3. */
export class ScanService implements LibraryScanPort {
  private readonly items: LibraryItemScanner
  /** By item id: settles when the last scan asked for has ended. Never rejects. */
  private readonly itemScans = new Map<string, Promise<void>>()

  constructor(ctx: PortContext) {
    this.items = new LibraryItemScanner(createScanContext(ctx))
  }

  scanLibraryItem(libraryItemId: string): Promise<number> {
    return this.scanLibraryItemWithDetails(libraryItemId, null)
  }

  /** `details`: where the watcher found a renamed item. Scans of one item run one after the other: at the same time, both would add a new episode. */
  scanLibraryItemWithDetails(libraryItemId: string, details: UpdatedItemDetails | null): Promise<number> {
    const scan = (this.itemScans.get(libraryItemId) ?? Promise.resolve()).then(() => this.items.scanLibraryItem(libraryItemId, details))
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

  /** Also true while one waits. */
  isScanningLibraryItem(): boolean {
    return this.itemScans.size > 0
  }

  scan(_library: LibraryWithFolders, _forceRescan: boolean): Promise<void> {
    return Promise.resolve()
  }

  isScanning(_libraryId: string): boolean {
    return false
  }

  addScanning(_libraryId: string): void {}

  isScanCanceled(_libraryId: string): boolean {
    return false
  }

  removeScanning(_libraryId: string): void {}

  setCancelLibraryScan(_libraryId: string): void {}

  scanFilesChanged(_updates: PendingFileUpdate[], task: TaskHandle): Promise<void> {
    task.setFinished()
    return Promise.resolve()
  }
}
