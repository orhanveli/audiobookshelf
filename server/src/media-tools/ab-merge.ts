// Legacy managers/AbMergeManager.js: merges a book's audio files into one m4b, embeds the metadata, backs the originals up to the item cache.
import { copyFile, mkdir, rename, rm } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { copyToExisting, isWritable } from '../lib/file-ops'
import { logger } from '../lib/logger'
import type { TaskHandle } from '../ports'
import type { PortContext } from '../ports/context'
import { bookIncludedAudioFiles } from '../serializers/book'
import type { BookExpanded, LibraryItemExpanded } from '../services/library-items'
import { validateEncodeOptions } from './encode-options'
import { ffMetadataObject, writeFFMetadataFile } from './ffmetadata'
import { embedFile, mergeAudioFiles } from './ffmpeg-helpers'
import { TrackProgressMonitor } from './track-progress'

interface PendingMerge {
  task: TaskHandle
  controller: AbortController
  /** The merge or embed under way; as legacy's `task.data.ffmpeg` it stays set when that failed. */
  ffmpeg: Promise<void> | null
}

type MergeData = ReturnType<AbMerge['taskData']>

const ENCODE_FRACTION = 0.95
const EMBED_FRACTION = 1 - ENCODE_FRACTION

/** Legacy `fs.move(src, dest, { overwrite: true })`: the item cache is often on another volume than the library. */
async function move(src: string, dest: string): Promise<void> {
  try {
    await rename(src, dest)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
    await copyFile(src, dest)
    await rm(src)
  }
}

export class AbMerge {
  private pending: PendingMerge[] = []
  private stopped = false

  constructor(private readonly ctx: PortContext) {}

  /** Legacy `getPendingTaskByLibraryItemId`: set from the written ffmetadata file until the task is removed. */
  pendingTaskFor(libraryItemId: string): TaskHandle | null {
    return this.pending.find((p) => p.task.data.libraryItemId === libraryItemId)?.task ?? null
  }

  cancelEncode(task: TaskHandle): Promise<void> {
    task.setFailed({ text: 'Task canceled by user', key: 'MessageTaskCanceledByUser' })
    return this.removeTask(task, true)
  }

  /** Resolves once the merge has started, as legacy. `options` is the request's query, validated in `runAudiobookMerge`. */
  async startAudiobookMerge(userId: string, item: LibraryItemExpanded, options: Record<string, unknown>): Promise<void> {
    const media = item.media as BookExpanded
    const data = this.taskData(userId, item, options)
    const task = this.ctx.ports().tasks.createAndAddTask('encode-m4b', { text: 'Encoding M4b', key: 'MessageTaskEncodingM4b' }, { text: `Encoding audiobook "${media.title}" into a single m4b file.`, key: 'MessageTaskEncodingM4bDescription', subs: [media.title!] }, false, data)
    logger.info(`Start m4b encode for ${item.id} - TaskId: ${task.id}`)

    // On failure the ffmetadata write below fails the task (legacy: unhandled rejection, process exit).
    await mkdir(data.itemCachePath, { recursive: true }).catch((error) => logger.error(`[AbMergeManager] Failed to create "${data.itemCachePath}"`, error))

    void this.runAudiobookMerge(item, task, data).catch((error) => logger.error(`[AbMergeManager] Task ${task.id} failed`, error))
  }

  /** Shutdown: kills the running ffmpeg and waits for it; from here on nothing is emitted and no file is removed. */
  async stop(): Promise<void> {
    this.stopped = true
    for (const { controller } of this.pending) controller.abort()
    await Promise.allSettled(this.pending.map((p) => p.ffmpeg))
  }

  /** Legacy `taskData`, keys in legacy order (sent to the clients with the task). */
  private taskData(userId: string, item: LibraryItemExpanded, options: Record<string, unknown>) {
    const media = item.media as BookExpanded
    const audioFiles = bookIncludedAudioFiles(media)
    const path = item.path!
    const audiobookBaseName = item.isFile ? basename(path, extname(path)) : basename(path)
    const targetFilename = audiobookBaseName + '.m4b'
    const itemCachePath = join(this.ctx.config.metadataPath, 'cache/items', item.id)
    const libraryItemDir = item.isFile ? dirname(path) : path
    return {
      libraryItemId: item.id,
      libraryItemDir,
      userId,
      originalTrackPaths: audioFiles.map((t) => t.metadata.path),
      inos: audioFiles.map((f) => f.ino),
      tempFilepath: join(itemCachePath, targetFilename),
      targetFilename,
      targetFilepath: join(libraryItemDir, targetFilename),
      itemCachePath,
      ffmetadataObject: ffMetadataObject(item, 1),
      chapters: media.chapters?.map((c) => ({ ...c })),
      coverPath: media.coverPath,
      ffmetadataPath: join(itemCachePath, 'ffmetadata.txt'),
      duration: media.duration,
      encodeOptions: options
    }
  }

  private async runAudiobookMerge(item: LibraryItemExpanded, task: TaskHandle, data: MergeData): Promise<void> {
    // Make sure the target directory is writable
    if (!(await isWritable(data.libraryItemDir))) {
      logger.error(`[AbMergeManager] Target directory is not writable: ${data.libraryItemDir}`)
      task.setFailed({ text: 'Target directory is not writable', key: 'MessageTaskTargetDirectoryNotWritable' })
      return this.removeTask(task, true)
    }

    if (!(await writeFFMetadataFile(data.ffmetadataObject, data.chapters ?? null, data.ffmetadataPath))) {
      logger.error(`[AudioMetadataManager] Failed to write ffmetadata file for audiobook "${data.libraryItemId}"`)
      task.setFailed({ text: 'Failed to write metadata file', key: 'MessageTaskFailedToWriteMetadataFile' })
      return this.removeTask(task, true)
    }

    if (this.stopped) return
    const pending: PendingMerge = { task, controller: new AbortController(), ffmpeg: null }
    this.pending.push(pending)

    const runner = this.ctx.deps().media
    const audioFiles = bookIncludedAudioFiles(item.media as BookExpanded)
    const libraryItemId = item.id
    try {
      const monitor = new TrackProgressMonitor(
        audioFiles.map((t) => t.duration),
        (i) => this.adminEmitter('track_started', { libraryItemId, ino: data.inos[i] }),
        (i, progressInTrack, taskProgress) => {
          this.adminEmitter('track_progress', { libraryItemId, ino: data.inos[i], progress: progressInTrack })
          this.adminEmitter('task_progress', { libraryItemId, progress: taskProgress * ENCODE_FRACTION })
        },
        (i) => this.adminEmitter('track_finished', { libraryItemId, ino: data.inos[i] })
      )
      const options = validateEncodeOptions(data.encodeOptions)
      if (!options) throw new Error('Invalid encode options')
      await this.runFfmpeg(pending, (signal) => mergeAudioFiles(runner, audioFiles, data.duration ?? 0, data.itemCachePath, data.tempFilepath, options, (progress) => monitor.update(progress), signal))
      monitor.finish()
    } catch (error) {
      if ((error as Error).message === 'FFMPEG_CANCELED') {
        logger.info(`[AbMergeManager] Task cancelled ${task.id}`)
        return
      }
      logger.error(`[AbMergeManager] mergeAudioFiles failed`, error)
      task.setFailed({ text: 'Failed to merge audio files', key: 'MessageTaskFailedToMergeAudioFiles' })
      return this.removeTask(task, true)
    }

    // Write metadata to merged file
    try {
      const input = { audioFilePath: data.tempFilepath, coverFilePath: data.coverPath, metadataFilePath: data.ffmetadataPath, track: 1, mimeType: 'audio/mp4' }
      const onPercent = (percent: number) => {
        const progress = 100 * ENCODE_FRACTION + percent * EMBED_FRACTION
        logger.debug(`[AbMergeManager] Embedding metadata progress: ${progress}`)
        this.adminEmitter('task_progress', { libraryItemId, progress })
      }
      await this.runFfmpeg(pending, (signal) => embedFile(runner, input, data.duration ?? 0, onPercent, signal))
    } catch (error) {
      if ((error as Error).message === 'FFMPEG_CANCELED') {
        logger.info(`[AbMergeManager] Task cancelled ${task.id}`)
        return
      }
      logger.error(`[AbMergeManager] Failed to embed metadata in file "${data.tempFilepath}"`)
      const filename = basename(data.tempFilepath)
      task.setFailed({ text: `Failed to embed metadata in file ${filename}`, key: 'MessageTaskFailedToEmbedMetadataInFile', subs: [filename] })
      return this.removeTask(task, true)
    }

    // Move library item tracks to cache
    for (const [index, trackPath] of data.originalTrackPaths.entries()) {
      let moveToPath = join(data.itemCachePath, basename(trackPath))
      // If the track is the same as the temp file, we need to rename it to avoid overwriting it
      if (data.tempFilepath === moveToPath) {
        const ext = extname(data.tempFilepath)
        moveToPath = join(data.itemCachePath, basename(data.tempFilepath, ext) + '.backup' + ext)
      }

      logger.debug(`[AbMergeManager] Backing up original track "${trackPath}" to ${moveToPath}`)
      if (index === 0) {
        // copy the first track to the cache directory
        await copyFile(trackPath, moveToPath).catch((err) => logger.error(`[AbMergeManager] Failed to copy track "${trackPath}" to "${moveToPath}"`, err))
      } else {
        // move the rest of the tracks to the cache directory
        await move(trackPath, moveToPath).catch((err) => logger.error(`[AbMergeManager] Failed to move track "${trackPath}" to "${moveToPath}"`, err))
      }
    }

    // Move m4b to target, preserving the original track's permissions
    logger.debug(`[AbMergeManager] Moving m4b from ${data.tempFilepath} to ${data.targetFilepath}`)
    try {
      const firstTrackPath = data.originalTrackPaths[0]!
      await copyToExisting(data.tempFilepath, firstTrackPath)
      await rename(firstTrackPath, data.targetFilepath)
      await rm(data.tempFilepath, { force: true })
    } catch (err) {
      logger.error(`[AbMergeManager] Failed to move m4b from ${data.tempFilepath} to ${data.targetFilepath}`, err)
      task.setFailed({ text: 'Failed to move m4b file', key: 'MessageTaskFailedToMoveM4bFile' })
      return this.removeTask(task, true)
    }

    await rm(data.ffmetadataPath, { force: true })

    task.setFinished()
    await this.removeTask(task, false)
    logger.info(`[AbMergeManager] Ab task finished ${task.id}`)
  }

  /** Holds `run` as the task's ffmpeg. An abort that lands after ffmpeg exited still cancels, so the run never moves files under a cancelled task. */
  private async runFfmpeg(pending: PendingMerge, run: (signal: AbortSignal) => Promise<void>): Promise<void> {
    const { signal } = pending.controller
    pending.ffmpeg = run(signal)
    await pending.ffmpeg
    if (signal.aborted) throw new Error('FFMPEG_CANCELED')
    pending.ffmpeg = null
  }

  private adminEmitter(event: string, data: unknown): void {
    if (!this.stopped) this.ctx.ports().realtime.adminEmitter(event, data)
  }

  private async removeTask(task: TaskHandle, removeTempFilepath: boolean): Promise<void> {
    if (this.stopped) return
    logger.info('[AbMergeManager] Removing task ' + task.id)

    const pending = this.pending.find((p) => p.task.id === task.id)
    if (pending) {
      this.pending = this.pending.filter((p) => p !== pending)
      if (pending.ffmpeg) {
        logger.warn(`[AbMergeManager] Killing ffmpeg process for task ${task.id}`)
        pending.controller.abort()
        // wait for ffmpeg to exit, so that the output file is unlocked
        await pending.ffmpeg.catch(() => {})
      }
    }

    if (removeTempFilepath) {
      // On failed tasks remove the bad file if it exists
      await this.removeFile(task.data.tempFilepath as string, 'target file')
      await this.removeFile(task.data.ffmetadataPath as string, 'ffmetadata file')
    }

    this.ctx.ports().tasks.taskFinished(task)
  }

  private async removeFile(path: string, label: string): Promise<void> {
    try {
      await rm(path)
      logger.info(`[AbMergeManager] Deleted ${label}`, path)
    } catch (err) {
      const { code } = err as NodeJS.ErrnoException
      if (code !== 'ENOENT' && code !== 'ENOTDIR') logger.error(`[AbMergeManager] Failed to delete ${label}`, err)
    }
  }
}
