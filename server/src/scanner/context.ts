import type { PortContext } from '../ports/context'
import { AudioFileScanner } from './audio-file-scanner'

/** What every scanner class takes. */
export interface ScanContext {
  ctx: PortContext
  audioFiles: AudioFileScanner
  /** Throws until SC1.6 adds `BookScanner`. */
  books: never
  /** Throws until SC1.7 adds `PodcastScanner`. */
  podcasts: never
}

export function createScanContext(ctx: PortContext): ScanContext {
  return {
    ctx,
    audioFiles: new AudioFileScanner({ ctx }),
    get books(): never {
      throw new Error('not wired')
    },
    get podcasts(): never {
      throw new Error('not wired')
    }
  }
}
