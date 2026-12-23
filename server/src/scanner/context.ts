import type { PortContext } from '../ports/context'
import { AudioFileScanner } from './audio-file-scanner'
import { BookScanner } from './book-scanner'

/** What every scanner class takes. */
export interface ScanContext {
  ctx: PortContext
  audioFiles: AudioFileScanner
  books: BookScanner
  /** Throws until SC1.7 adds `PodcastScanner`. */
  podcasts: never
}

export function createScanContext(ctx: PortContext): ScanContext {
  const sc: ScanContext = {
    ctx,
    audioFiles: new AudioFileScanner({ ctx }),
    get books() {
      return books
    },
    get podcasts(): never {
      throw new Error('not wired')
    }
  }
  const books = new BookScanner(sc)
  return sc
}
