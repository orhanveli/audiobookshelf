import { join } from 'node:path'
import { logger } from '../lib/logger'
import { rawProbe } from '../media/prober'
import type { MediaToolsPort } from '../ports'
import type { PortContext } from '../ports/context'
import { bookIncludedAudioFiles } from '../serializers/book'
import type { BookExpanded, LibraryItemExpanded } from '../services/library-items'
import type { AuthedUser } from '../services/tokens'
import { AbMerge } from './ab-merge'
import { AudioMetadata } from './audio-metadata'
import { ffMetadataObject } from './ffmetadata'
import { removePartialBackups } from './original-files'

/** `MediaToolsPort`: legacy's `AbMergeManager` and `AudioMetadataManager` behind one port, plus the ffprobe and metadata-object reads. */
export class MediaToolsService implements MediaToolsPort {
  /** How long `stop()` waits for files that are being moved; with the cron's 5 s it stays under the shutdown's 10 s. A field so tests can shorten it. */
  stopTimeoutMs = 4000

  private readonly merge: AbMerge
  private readonly metadata: AudioMetadata

  constructor(private readonly ctx: PortContext) {
    this.merge = new AbMerge(ctx)
    this.metadata = new AudioMetadata(ctx)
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

  /** Legacy `AudioMetadataManager.handleBatchEmbed`. */
  embedMetadata(user: AuthedUser, items: LibraryItemExpanded[], options: Record<string, unknown>): void {
    for (const item of items) this.metadata.updateMetadataForItem(user.id, item, options)
  }

  isEmbedding(libraryItemId: string): boolean {
    return this.metadata.isQueuedOrProcessing(libraryItemId)
  }

  /** Read by `GET /api/tasks?include=queue` through `TaskPort.queuedEmbedMetadata` (`ports/real.ts`). */
  queuedTaskData(): unknown[] {
    return this.metadata.queuedTaskData()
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

  /** Startup, before any job runs. */
  removePartialBackups(): Promise<void> {
    return removePartialBackups(join(this.ctx.config.metadataPath, 'cache/items'))
  }

  /** Shutdown: refuses new jobs, kills every running ffmpeg, and lets a file that is being moved or replaced get there. */
  async stop(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<false>((resolve) => (timer = setTimeout(() => resolve(false), this.stopTimeoutMs)))
    const ended = await Promise.race([Promise.all([this.merge.stop(), this.metadata.stop()]), timeout])
    clearTimeout(timer)
    if (!ended) logger.error('[MediaToolsService] A file is still being moved, not waiting any longer')
  }
}
