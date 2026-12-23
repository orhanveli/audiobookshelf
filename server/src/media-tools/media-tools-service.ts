import { logger } from '../lib/logger'
import { rawProbe } from '../media/prober'
import type { MediaToolsPort } from '../ports'
import type { PortContext } from '../ports/context'
import { bookIncludedAudioFiles } from '../serializers/book'
import type { BookExpanded, LibraryItemExpanded } from '../services/library-items'
import type { AuthedUser } from '../services/tokens'
import { AbMerge } from './ab-merge'
import { ffMetadataObject } from './ffmetadata'

/** `MediaToolsPort`: legacy's `AbMergeManager` and `AudioMetadataManager` behind one port, plus the ffprobe and metadata-object reads. */
export class MediaToolsService implements MediaToolsPort {
  private readonly merge: AbMerge

  constructor(private readonly ctx: PortContext) {
    this.merge = new AbMerge(ctx)
  }

  encodeM4b(user: AuthedUser, item: LibraryItemExpanded, options: Record<string, unknown>): void {
    void this.merge.startAudiobookMerge(user.id, item, options).catch((error) => logger.error('[AbMergeManager] startAudiobookMerge failed', error))
  }

  async cancelEncode(libraryItemId: string): Promise<void> {
    const task = this.merge.pendingTaskFor(libraryItemId)
    if (task) await this.merge.cancelEncode(task)
  }

  isEncoding(libraryItemId: string): boolean {
    return this.merge.pendingTaskFor(libraryItemId) !== null
  }

  // MT3 (AudioMetadata); until then the no-op port's behaviour.
  embedMetadata(_user: AuthedUser, _items: LibraryItemExpanded[], _options: Record<string, unknown>): void {}
  isEmbedding(_libraryItemId: string): boolean {
    return false
  }

  /** Legacy `AudioFileScanner.probeAudioFile`. */
  ffprobe(path: string): Promise<unknown> {
    logger.debug(`[AudioFileScanner] Running ffprobe for audio file at "${path}"`)
    return rawProbe(this.ctx.deps().media, path)
  }

  /** Legacy `AudioMetadataManager.getMetadataObjectForApi`. */
  async metadataObject(item: LibraryItemExpanded): Promise<unknown> {
    return ffMetadataObject(item, bookIncludedAudioFiles(item.media as BookExpanded).length)
  }
}
