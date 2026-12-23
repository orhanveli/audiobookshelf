import type { LibraryScanPort, PendingFileUpdate, TaskHandle } from '../ports'
import type { PortContext } from '../ports/context'
import type { LibraryWithFolders } from '../services/libraries'
import { createScanContext } from './context'
import { LibraryItemScanner, type UpdatedItemDetails } from './library-item-scanner'

/** Legacy `LibraryItemScanner` and `LibraryScanner` behind the port. Library scans and watcher batches answer as the no-op port until SC2.2 and SC2.3. */
export class ScanService implements LibraryScanPort {
  private readonly items: LibraryItemScanner
  private runningItemScans = 0

  constructor(ctx: PortContext) {
    this.items = new LibraryItemScanner(createScanContext(ctx))
  }

  scanLibraryItem(libraryItemId: string): Promise<number> {
    return this.scanLibraryItemWithDetails(libraryItemId, null)
  }

  /** `details`: where the watcher found a renamed item. */
  async scanLibraryItemWithDetails(libraryItemId: string, details: UpdatedItemDetails | null): Promise<number> {
    this.runningItemScans++
    try {
      return await this.items.scanLibraryItem(libraryItemId, details)
    } finally {
      this.runningItemScans--
    }
  }

  isScanningLibraryItem(): boolean {
    return this.runningItemScans > 0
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
