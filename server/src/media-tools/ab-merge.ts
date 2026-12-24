// Legacy managers/AbMergeManager.js: merges a book's audio files into one m4b, embeds the metadata, backs the originals up to the item cache.
import { mkdirSync } from 'node:fs'
import { lstat, readdir, rename, rm } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { isWritable } from '../lib/file-ops'
import { logger } from '../lib/logger'
import { removePartialsNextTo } from '../lib/partial-files'
import type { TaskHandle } from '../ports'
import type { PortContext } from '../ports/context'
import { bookIncludedAudioFiles } from '../serializers/book'
import type { BookExpanded, LibraryItemExpanded } from '../services/library-items'
import { validateEncodeOptions } from './encode-options'
import { ffMetadataObject, writeFFMetadataFile } from './ffmetadata'
import { embedFile, mergeAudioFiles } from './ffmpeg-helpers'
import { copyBackup, placeBackup, replaceOriginal, reserveFile, samePath, withSuffix } from './original-files'
import { TrackProgressMonitor } from './track-progress'

interface PendingMerge {
  task: TaskHandle
  controller: AbortController
  /** The latest merge or embed. Null once the files are being moved: from then on the task cannot be cancelled. */
  ffmpeg: Promise<void> | null
}

type MergeData = ReturnType<AbMerge['taskData']>

const ENCODE_FRACTION = 0.95
const EMBED_FRACTION = 1 - ENCODE_FRACTION

/** Legacy `fs.move(src, dest, { overwrite: true })`: the item cache is often on another volume than the library; some mounts answer EPERM. */
async function moveBackup(src: string, path: string): Promise<string> {
  try {
    return await placeBackup(src, path)
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException
    if (code !== 'EXDEV' && code !== 'EPERM') throw error
    const backupPath = await copyBackup(src, path, '[AbMergeManager]')
    await rm(src)
    return backupPath
  }
}

/** A library file at the m4b's path that is not one of the merged tracks (an excluded audio file). An unreadable one counts: its backup then fails the task. */
async function hasOtherFileAtTarget({ originalTrackPaths, targetFilepath }: MergeData): Promise<boolean> {
  if (originalTrackPaths.includes(targetFilepath)) return false
  const exists = await lstat(targetFilepath).then(
    (stats) => !stats.isDirectory(), // the final rename fails on a folder, nothing is replaced
    (error: NodeJS.ErrnoException) => error.code !== 'ENOENT'
  )
  if (!exists || !originalTrackPaths.some((trackPath) => samePath(trackPath, targetFilepath))) return exists
  // A track `<base>.M4B`: on a case-insensitive mount it is the file just found, and the folder lists it under its own name only.
  return readdir(dirname(targetFilepath)).then(
    (names) => names.includes(basename(targetFilepath)),
    () => true
  )
}

/** Legacy's path for a file's backup: its own name in the item cache, or `<base>.backup<ext>` when that is the m4b's name. A taken name is stepped over (`placeBackup`). */
function backupPathOf(file: string, { itemCachePath, targetFilename }: MergeData): string {
  const path = join(itemCachePath, basename(file))
  return samePath(basename(file), targetFilename) ? withSuffix(path, '.backup') : path
}

export class AbMerge {
  private pending: PendingMerge[] = []
  /** Every encode until its last file step, for `stop()`. */
  private readonly runs = new Set<Promise<void>>()
  private stopped = false

  constructor(private readonly ctx: PortContext) {}

  /** Legacy `getPendingTaskByLibraryItemId`: set from the written ffmetadata file until the task is removed. */
  pendingTaskFor(libraryItemId: string): TaskHandle | null {
    return this.pending.find((p) => p.task.data.libraryItemId === libraryItemId)?.task ?? null
  }

  /** Ignored once the files are being moved: the task then finishes (`porting/media-tools.md`). */
  async cancelEncode(task: TaskHandle): Promise<void> {
    if (this.pending.some((p) => p.task.id === task.id && !p.ffmpeg)) return
    task.setFailed({ text: 'Task canceled by user', key: 'MessageTaskCanceledByUser' })
    return this.removeTask(task, true)
  }

  /** Resolves once the merge has started, as legacy. `options` is the request's query, validated in `runAudiobookMerge`. */
  async startAudiobookMerge(userId: string, item: LibraryItemExpanded, options: Record<string, unknown>): Promise<void> {
    if (this.stopped) return
    const media = item.media as BookExpanded
    const data = this.taskData(userId, item, options)
    let cacheError: unknown = null
    try {
      mkdirSync(data.itemCachePath, { recursive: true })
      data.tempFilepath = reserveFile(data.tempFilepath) // a file of that name can be the only untouched original (an embed's backup)
    } catch (error) {
      cacheError = error // legacy: unhandled rejection, process exit
    }
    const task = this.ctx.ports().tasks.createAndAddTask('encode-m4b', { text: 'Encoding M4b', key: 'MessageTaskEncodingM4b' }, { text: `Encoding audiobook "${media.title}" into a single m4b file.`, key: 'MessageTaskEncodingM4bDescription', subs: [media.title!] }, false, data)
    logger.info(`Start m4b encode for ${item.id} - TaskId: ${task.id}`)

    if (cacheError) {
      logger.error(`[AbMergeManager] Failed to create "${data.tempFilepath}"`, cacheError)
      task.setFailed({ text: 'Failed to write metadata file', key: 'MessageTaskFailedToWriteMetadataFile' })
      return this.removeTask(task, false) // the temp file is not this task's
    }

    const run = this.runAudiobookMerge(item, task, data)
      .catch((error) => logger.error(`[AbMergeManager] Task ${task.id} failed`, error))
      .finally(() => this.runs.delete(run))
    this.runs.add(run)
  }

  /**
   * Shutdown: refuses new encodes and kills the running ffmpeg; the temp files go, as on a cancel. Files that are being moved are moved to the
   * end (`MediaToolsService.stop` limits the wait). Nothing is emitted from here on.
   */
  async stop(): Promise<void> {
    this.stopped = true
    for (const { controller } of this.pending) controller.abort()
    await Promise.all(this.runs)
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

    await removePartialsNextTo(data.originalTrackPaths)

    if (!(await writeFFMetadataFile(data.ffmetadataObject, data.chapters ?? null, data.ffmetadataPath))) {
      logger.error(`[AudioMetadataManager] Failed to write ffmetadata file for audiobook "${data.libraryItemId}"`)
      task.setFailed({ text: 'Failed to write metadata file', key: 'MessageTaskFailedToWriteMetadataFile' })
      return this.removeTask(task, true)
    }

    if (this.stopped) return this.removeTask(task, true)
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
        if (this.pending.includes(pending)) await this.removeTask(task, true) // by `stop()`; `cancelEncode` removes the task itself
        return
      }
      logger.error(`[AbMergeManager] mergeAudioFiles failed`, error)
      task.setFailed({ text: 'Failed to merge audio files', key: 'MessageTaskFailedToMergeAudioFiles' })
      return this.removeTask(task, true)
    }

    // Write metadata to merged file
    try {
      const input = { audioFilePath: data.tempFilepath, coverFilePath: data.coverPath, metadataFilePath: data.ffmetadataPath, track: 1, mimeType: 'audio/mp4', chapterCount: data.chapters?.length }
      const onPercent = (percent: number) => {
        const progress = 100 * ENCODE_FRACTION + percent * EMBED_FRACTION
        logger.debug(`[AbMergeManager] Embedding metadata progress: ${progress}`)
        this.adminEmitter('task_progress', { libraryItemId, progress })
      }
      await this.runFfmpeg(pending, (signal) => embedFile(runner, input, data.duration ?? 0, onPercent, signal))
      if (pending.controller.signal.aborted) throw new Error('FFMPEG_CANCELED')
      pending.ffmpeg = null // no await since the check: no cancel can slip in between
    } catch (error) {
      if ((error as Error).message === 'FFMPEG_CANCELED') {
        logger.info(`[AbMergeManager] Task cancelled ${task.id}`)
        if (this.pending.includes(pending)) await this.removeTask(task, true) // by `stop()`; `cancelEncode` removes the task itself
        return
      }
      logger.error(`[AbMergeManager] Failed to embed metadata in file "${data.tempFilepath}"`)
      const filename = data.targetFilename // legacy's text; the temp file may have another name
      task.setFailed({ text: `Failed to embed metadata in file ${filename}`, key: 'MessageTaskFailedToEmbedMetadataInFile', subs: [filename] })
      return this.removeTask(task, true)
    }

    // Back up the library item's tracks to the cache. The first one is copied: the m4b takes its place, then its new name. A file that
    // already has that name is replaced too, so it goes next: if either backup fails, nothing has left the library yet.
    const files = (await hasOtherFileAtTarget(data)) ? [...data.originalTrackPaths, data.targetFilepath] : data.originalTrackPaths
    const tracks = files.map((trackPath, index) => ({ trackPath, index, replaced: index === 0 || samePath(trackPath, data.targetFilepath) }))
    for (const { trackPath, index, replaced } of [...tracks.filter((t) => t.replaced), ...tracks.filter((t) => !t.replaced)]) {
      const path = backupPathOf(trackPath, data)
      try {
        const backupPath = await (index === 0 ? copyBackup(trackPath, path, '[AbMergeManager]') : moveBackup(trackPath, path))
        logger.debug(`[AbMergeManager] Backing up original track "${trackPath}" to ${backupPath}`)
      } catch (err) {
        logger.error(`[AbMergeManager] Failed to ${index === 0 ? 'copy' : 'move'} track "${trackPath}" to "${data.itemCachePath}"`, err)
        if (!replaced) continue // it stays in the library, as in legacy
        const filename = basename(trackPath)
        task.setFailed({ text: `Failed to backup audio file "${filename}"`, key: 'MessageTaskFailedToBackupAudioFile', subs: [filename] })
        return this.removeTask(task, true)
      }
      // Nothing has left the library yet, and the rest can take longer than a shutdown may.
      if (index === 0 && this.stopped) return this.removeTask(task, true)
    }

    // Move m4b to target, preserving the original track's owner and permissions
    logger.debug(`[AbMergeManager] Moving m4b from ${data.tempFilepath} to ${data.targetFilepath}`)
    try {
      const firstTrackPath = data.originalTrackPaths[0]!
      await replaceOriginal(data.tempFilepath, firstTrackPath)
      await rename(firstTrackPath, data.targetFilepath)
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

  /** Holds `run` as the task's ffmpeg. An abort that lands before it started or after it exited still cancels. */
  private async runFfmpeg(pending: PendingMerge, run: (signal: AbortSignal) => Promise<void>): Promise<void> {
    const { signal } = pending.controller
    pending.ffmpeg = run(signal)
    await pending.ffmpeg.catch((error) => {
      if (!signal.aborted) throw error
    })
    if (signal.aborted) throw new Error('FFMPEG_CANCELED')
  }

  private adminEmitter(event: string, data: unknown): void {
    if (!this.stopped) this.ctx.ports().realtime.adminEmitter(event, data)
  }

  private async removeTask(task: TaskHandle, removeTempFilepath: boolean): Promise<void> {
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

    if (!this.stopped) this.ctx.ports().tasks.taskFinished(task)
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
