import type { PortContext } from '../ports/context'
import { AudioFileScanner } from './audio-file-scanner'
import { BookScanner } from './book-scanner'
import { PodcastScanner } from './podcast-scanner'

/** What every scanner class takes. */
export interface ScanContext {
  ctx: PortContext
  audioFiles: AudioFileScanner
  books: BookScanner
  podcasts: PodcastScanner
}

export function createScanContext(ctx: PortContext): ScanContext {
  const sc: ScanContext = {
    ctx,
    audioFiles: new AudioFileScanner({ ctx }),
    get books() {
      return books
    },
    get podcasts() {
      return podcasts
    }
  }
  const books = new BookScanner(sc)
  const podcasts = new PodcastScanner(sc)
  return sc
}
