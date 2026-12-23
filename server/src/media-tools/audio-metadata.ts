// Legacy managers/AudioMetadataManager.js: embeds a book's metadata, cover and chapters into its audio files, one book at a time.
import { constants, existsSync } from 'node:fs'
import { access, mkdir, readdir, rm, rmdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isWritable } from '../lib/file-ops'
import { logger } from '../lib/logger'
import type { TaskHandle, TaskString } from '../ports'
import type { PortContext } from '../ports/context'
import { bookIncludedAudioFiles } from '../serializers/book'
import type { BookExpanded, LibraryItemExpanded } from '../services/library-items'
import { ffMetadataObject, writeFFMetadataFile } from './ffmetadata'
import { embedFile } from './ffmpeg-helpers'
import { copyBackup, freePath } from './original-files'

type EmbedData = ReturnType<AudioMetadata['taskData']>
interface EmbedTask {
  task: TaskHandle
  data: EmbedData
}

const MAX_CONCURRENT_TASKS = 1

/** Copies `path` to the item cache under a name no file there has, compared without case (`samePath`). A failed copy leaves nothing. */
async function backUp(path: string, itemCachePath: string): Promise<string> {
  const names = new Set((await readdir(itemCachePath)).map((name) => name.toLowerCase()))
  const backupPath = freePath(join(itemCachePath, basename(path)), (candidate) => names.has(basename(candidate).toLowerCase()))
  try {
    await copyBackup(path, backupPath, '[AudioMetadataManager]')
  } catch (error) {
    await rm(backupPath, { force: true }).catch(() => {}) // half a file must not look like a backup
    throw error
  }
  return backupPath
}

export class AudioMetadata {
  private running: EmbedTask[] = []
  private queued: EmbedTask[] = []
  private readonly controller = new AbortController()
  /** The file being embedded, with its final replacement. */
  private embedding: Promise<void> | null = null

  constructor(private readonly ctx: PortContext) {}

  private get stopped(): boolean {
    return this.controller.signal.aborted
  }

  /** Legacy `getQueuedTaskData`. */
  queuedTaskData(): unknown[] {
    return this.queued.map(({ task }) => task.data)
  }

  /** Legacy `getIsLibraryItemQueuedOrProcessing`. */
  isQueuedOrProcessing(libraryItemId: string): boolean {
    return [...this.queued, ...this.running].some(({ data }) => data.libraryItemId === libraryItemId)
  }

  updateMetadataForItem(userId: string, item: LibraryItemExpanded, options: { forceEmbedChapters?: unknown; backup?: unknown }): void {
    if (this.stopped) return
    const { title } = item.media as BookExpanded
    const data = this.taskData(userId, item, !!options.forceEmbedChapters, !!options.backup)
    const task = this.ctx.ports().tasks.createTask('embed-metadata', { text: 'Embedding Metadata', key: 'MessageTaskEmbeddingMetadata' }, { text: `Embedding metadata in audiobook "${title}".`, key: 'MessageTaskEmbeddingMetadataDescription', subs: [title!] }, false, data)

    if (this.running.length >= MAX_CONCURRENT_TASKS) {
      logger.info(`[AudioMetadataManager] Queueing embed metadata for audiobook "${title}"`)
      this.adminEmitter('metadata_embed_queue_update', { libraryItemId: item.id, queued: true })
      this.queued.push({ task, data })
    } else {
      this.start({ task, data })
    }
  }

  /** Shutdown: drops the queue, kills the running ffmpeg and waits for it, or for a finished file to take its original's place. Emits nothing, removes no file. */
  async stop(): Promise<void> {
    this.queued = []
    this.controller.abort()
    await this.embedding?.catch(() => {})
  }

  /** Legacy `taskData`, keys in legacy order (sent to the clients with the task). */
  private taskData(userId: string, item: LibraryItemExpanded, forceEmbedChapters: boolean, backupFiles: boolean) {
    const media = item.media as BookExpanded
    const audioFiles = bookIncludedAudioFiles(media)
    const itemCachePath = join(this.ctx.config.metadataPath, 'cache/items', item.id)
    const mimeType = audioFiles[0]!.mimeType
    return {
      libraryItemId: item.id,
      libraryItemDir: item.isFile ? dirname(item.path!) : item.path!,
      userId,
      audioFiles: audioFiles.map((af) => ({
        index: af.index,
        ino: af.ino,
        filename: af.metadata.filename,
        path: af.metadata.path,
        cachePath: join(itemCachePath, af.metadata.filename),
        duration: af.duration
      })),
      coverPath: media.coverPath,
      metadataObject: ffMetadataObject(item, audioFiles.length),
      itemCachePath,
      // Only writing chapters for single file audiobooks
      chapters: audioFiles.length === 1 || forceEmbedChapters ? (media.chapters ?? []).map((c) => ({ ...c })) : null,
      mimeType: audioFiles.some((a) => a.mimeType !== mimeType) ? null : mimeType,
      options: { forceEmbedChapters, backupFiles },
      duration: media.duration
    }
  }

  private start(entry: EmbedTask): void {
    this.running.push(entry)
    this.ctx.ports().tasks.addTask(entry.task)
    logger.info(`[AudioMetadataManager] Starting metadata embed task`, entry.task.toJSON().description)

    void this.run(entry.data).then((failure) => {
      if (this.stopped) return
      if (failure) entry.task.setFailed(failure)
      else entry.task.setFinished()
      this.handleTaskFinished(entry.task)
    })
  }

  /** Legacy `runMetadataEmbed`: the reason the task failed, or null. Never rejects. Once stopped the answer is not used. */
  private async run(data: EmbedData): Promise<TaskString | null> {
    // Ensure target directory is writable
    const targetDirWritable = await isWritable(data.libraryItemDir)
    logger.debug(`[AudioMetadataManager] Target directory ${data.libraryItemDir} writable: ${targetDirWritable}`)
    if (!targetDirWritable) {
      logger.error(`[AudioMetadataManager] Target directory is not writable: ${data.libraryItemDir}`)
      return { text: 'Target directory is not writable', key: 'MessageTaskTargetDirectoryNotWritable' }
    }

    // Ensure target audio files are writable
    for (const { path } of data.audioFiles) {
      try {
        await access(path, constants.W_OK)
      } catch {
        logger.error(`[AudioMetadataManager] Audio file is not writable: ${path}`)
        return { text: `Audio file "${basename(path)}" is not writable`, key: 'MessageTaskAudioFileNotWritable', subs: [basename(path)] }
      }
    }

    // Ensure item cache dir exists
    let cacheDirCreated = false
    if (!existsSync(data.itemCachePath)) {
      try {
        await mkdir(data.itemCachePath)
        cacheDirCreated = true
      } catch (err) {
        logger.error(`[AudioMetadataManager] Failed to create cache directory ${data.itemCachePath}`, err)
        return { text: 'Failed to create cache directory', key: 'MessageTaskFailedToCreateCacheDirectory' }
      }
    }

    // Create ffmetadata file
    const ffmetadataPath = join(data.itemCachePath, 'ffmetadata.txt')
    if (!(await writeFFMetadataFile(data.metadataObject, data.chapters, ffmetadataPath))) {
      logger.error(`[AudioMetadataManager] Failed to write ffmetadata file for audiobook "${data.libraryItemId}"`)
      return { text: 'Failed to write metadata file', key: 'MessageTaskFailedToWriteMetadataFile' }
    }

    // Tag audio files
    let cummulativeProgress = 0
    for (const af of data.audioFiles) {
      if (this.stopped) return null
      const failure = await this.tagAudioFile(data, af, ffmetadataPath, cummulativeProgress)
      if (failure) return failure
      cummulativeProgress += (af.duration / data.duration!) * 100
    }

    // Remove temp cache file/folder if not backing up
    if (!data.options.backupFiles && !this.stopped) {
      try {
        await rm(ffmetadataPath, { force: true })
        if (cacheDirCreated) await rmdir(data.itemCachePath) // only when empty: an encode may have put its backups there
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOTEMPTY') logger.error(`[AudioMetadataManager] Failed to clean up "${data.itemCachePath}"`, err)
      }
    }
    return null
  }

  private async tagAudioFile(data: EmbedData, af: EmbedData['audioFiles'][number], ffmetadataPath: string, cummulativeProgress: number): Promise<TaskString | null> {
    const { libraryItemId } = data
    const name = basename(af.path)
    this.adminEmitter('track_started', { libraryItemId, ino: af.ino })

    // Backup audio file
    if (data.options.backupFiles) {
      try {
        const backupFilePath = await backUp(af.path, data.itemCachePath)
        logger.debug(`[AudioMetadataManager] Backed up audio file at "${backupFilePath}"`)
      } catch (err) {
        logger.error(`[AudioMetadataManager] Failed to backup audio file "${af.path}"`, err)
        return { text: `Failed to backup audio file "${name}"`, key: 'MessageTaskFailedToBackupAudioFile', subs: [name] }
      }
      if (this.stopped) return null
    }

    try {
      const input = { audioFilePath: af.path, coverFilePath: data.coverPath, metadataFilePath: ffmetadataPath, track: af.index, mimeType: data.mimeType }
      const onPercent = (progress: number) => {
        this.adminEmitter('task_progress', { libraryItemId, progress: cummulativeProgress + progress * (af.duration / data.duration!) })
        this.adminEmitter('track_progress', { libraryItemId, ino: af.ino, progress })
      }
      this.embedding = embedFile(this.ctx.deps().media, input, af.duration, onPercent, this.controller.signal)
      await this.embedding
      logger.info(`[AudioMetadataManager] Successfully tagged audio file "${af.path}"`)
    } catch (err) {
      if (this.stopped) return null
      logger.error(`[AudioMetadataManager] Failed to tag audio file "${af.path}"`, err)
      return { text: `Failed to embed metadata in file "${name}"`, key: 'MessageTaskFailedToEmbedMetadataInFile', subs: [name] }
    }

    this.adminEmitter('track_finished', { libraryItemId, ino: af.ino })
    return null
  }

  private adminEmitter(event: string, data: unknown): void {
    if (!this.stopped) this.ctx.ports().realtime.adminEmitter(event, data)
  }

  private handleTaskFinished(task: TaskHandle): void {
    this.ctx.ports().tasks.taskFinished(task)
    this.running = this.running.filter((t) => t.task.id !== task.id)

    if (this.running.length < MAX_CONCURRENT_TASKS && this.queued.length) {
      logger.info(`[AudioMetadataManager] Task finished and dequeueing next task. ${this.queued.length} tasks queued.`)
      const next = this.queued.shift()!
      this.ctx.ports().realtime.emitter('metadata_embed_queue_update', { libraryItemId: next.data.libraryItemId, queued: false })
      this.start(next)
    } else if (this.running.length > 0) {
      logger.debug(`[AudioMetadataManager] Task finished but not dequeueing. Currently running ${this.running.length} tasks. ${this.queued.length} tasks queued.`)
    } else {
      logger.debug(`[AudioMetadataManager] Task finished and no tasks remain in queue`)
    }
  }
}
