import { ZipArchive } from 'archiver'
import { randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { access, constants, mkdir, readdir, rename, rm, stat } from 'node:fs/promises'
import { extname, join } from 'node:path'
import type { BackgroundService } from '../background'
import { runStartupCleanup } from '../db/startup-cleanup'
import { type CronTask, schedule } from '../lib/cron'
import type { UploadedFile } from '../lib/http-types'
import { logger } from '../lib/logger'
import StreamZip from '../lib/node-stream-zip.cjs'
import { sanitizeFilename } from '../lib/upload-path'
import type { BackupPort, PortResult, TaskJSON } from '../ports'
import type { PortContext } from '../ports/context'
import type { LibraryWithFolders } from '../services/libraries'
import { SERVER_VERSION } from '../version'
import { type BackupJSON, backupFromDetails, detailsString, newBackup } from './backup'
import { readBackupZip } from './backup-zip'
import { snapshotDb } from './db-snapshot'
import { restoreDbFrom } from './restore-db'
import { extractFolder } from './restore-metadata'

const EXTENSION = '.audiobookshelf'
/** The temporary names of `upload` and `runBackupNow`: `upload-<uuid>.tmp` and `<id>.audiobookshelf.tmp`. */
const TEMP_FILE = /^(upload-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}|\d{4}-\d{2}-\d{2}T\d{4}\.audiobookshelf)\.tmp$/
/** The temporary databases of `runBackupNow` and `applyNow` in the config folder, with SQLite's own files beside them. */
const TEMP_DB = /^absdatabase(\.\d{4}-\d{2}-\d{2}T\d{4}|-restore-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})\.sqlite(-wal|-shm|-journal)?$/
const SQLITE_SUFFIXES = ['', '-wal', '-shm', '-journal']

const STOPPED = { ok: false, status: 500 } as const

/** Size (0 when the file cannot be read, legacy `fileUtils.getFileSize`) and time (then now: never taken for the oldest). */
const getFileInfo = (path: string): Promise<{ size: number; mtimeMs: number }> => stat(path).catch(() => ({ size: 0, mtimeMs: Date.now() }))

/** Legacy `BackupManager` (`managers/BackupManager.js`). */
export class BackupService implements BackupPort, BackgroundService {
  private backups: BackupJSON[] = []
  /** The last backup, upload or apply, settled or not: they go one after the other. Never rejects. */
  private lastRun: Promise<unknown> = Promise.resolve()
  /** Resolved by `stop()`, for the `create()` calls still waiting. */
  private stopped = Promise.withResolvers<false>()
  private isStopped = false
  private scheduleTask: CronTask | null = null
  /** A scheduled backup is queued and has not begun. */
  private scheduledWaiting = false
  private readonly now: () => Date
  private readonly schedule: typeof schedule

  constructor(
    private readonly ctx: PortContext,
    opts: { now?: () => Date; schedule?: typeof schedule } = {}
  ) {
    this.now = opts.now ?? (() => new Date())
    this.schedule = opts.schedule ?? schedule
  }

  /** Legacy `init()`. A folder that cannot be made stops the server start. */
  async start(): Promise<void> {
    if (this.isStopped) {
      this.stopped = Promise.withResolvers<false>()
      this.isStopped = false
    }
    const path = this.backupPath()
    try {
      const exists = await access(path).then(
        () => true,
        () => false
      )
      if (!exists) await mkdir(path, { recursive: true })
    } catch (error) {
      logger.error(`[BackupManager] Failed to ensure backup directory at "${path}": ${(error as Error).message}`)
      throw new Error(`[BackupManager] Failed to ensure backup directory at "${path}"`, { cause: error })
    }
    await this.lastRun // started again after `stop()`: that run still uses its files
    await this.removeLeftovers(path, TEMP_FILE)
    await this.removeLeftovers(this.ctx.config.configPath, TEMP_DB)
    await this.loadBackups()
    if (!this.isStopped) this.scheduleCron()
  }

  /**
   * A running backup is left as legacy leaves it on exit, queued ones do not start. Waiting `create()` calls answer 500 now:
   * the HTTP server waits for handlers that are working (`stopServer`), and a long backup would outlast the shutdown timeout.
   */
  stop(): Promise<void> {
    this.scheduleTask?.stop()
    this.scheduleTask = null
    this.isStopped = true
    this.stopped.resolve(false)
    return Promise.resolve()
  }

  list(): BackupJSON[] {
    return [...this.backups]
  }

  backupPath(): string {
    return this.ctx.settings.serverSettings.backupPath
  }

  backupPathEnvSet(): boolean {
    return !!this.ctx.config.backupPathOverride
  }

  filePath(id: string): string | null {
    return this.backups.find((b) => b.id === id)?.fullPath ?? null
  }

  async create(): Promise<PortResult<unknown[]>> {
    return (await Promise.race([this.runBackup(), this.stopped.promise])) ? { ok: true, value: this.list() } : { ok: false, status: 500 }
  }

  async remove(id: string): Promise<void> {
    const backup = this.backups.find((b) => b.id === id)
    if (backup) await this.removeBackup(backup)
  }

  /** Legacy `requestApplyBackup`. A failure after the database was replaced does not undo it: the answer says what failed. */
  async apply(id: string, userId: string): Promise<PortResult> {
    const result = await this.exclusive(() => this.applyNow(id))
    if (!result.ok) return result
    const failed = result.value
    // Browsers refresh, also after a partial restore: the database is another one. After the answer, as legacy: the route hands
    // it over before the next timer. The user who asked must be able to read what failed; a refresh would remove it.
    setTimeout(() => {
      try {
        this.ctx.ports().realtime.emitter('backup_applied', undefined, failed.length ? (user) => user.id !== userId : undefined)
      } catch (error) {
        logger.error('[BackupManager] Failed to send backup_applied', error)
      }
    }, 0)
    if (!failed.length) return { ok: true, value: undefined }
    return { ok: false, status: 500, message: `The backup was only partly restored. The database was restored, but this failed: ${failed.join(', ')}. See the server logs.` }
  }

  /** Ok once the database was replaced, with the names of what failed after that. */
  private async applyNow(id: string): Promise<PortResult<string[]>> {
    const backup = this.backups.find((b) => b.id === id)
    if (!backup) return { ok: false, status: 404 }
    logger.info(`[BackupManager] Applying backup at "${backup.fullPath}"`)
    const refuse = (message: string, ...error: unknown[]): PortResult<never> => {
      logger.error(`[BackupManager] Failed to apply backup: ${message}`, ...error)
      return { ok: false, status: 500, message }
    }
    const running = this.runningTasks()
    if (running) return refuse(running)

    const zip = new StreamZip.async({ file: backup.fullPath })
    try {
      let hasDatabase: boolean
      try {
        hasDatabase = 'absdatabase.sqlite' in (await zip.entries())
      } catch (error) {
        return refuse('Failed to read backup file - backup might not be a valid .zip file', error)
      }
      if (!hasDatabase) return refuse('Invalid backup file. Does not include absdatabase.sqlite. This might be from an older Audiobookshelf server.')

      let failed: string[]
      const tempPath = join(this.ctx.config.configPath, `absdatabase-restore-${randomUUID()}.sqlite`)
      try {
        try {
          await zip.extract('absdatabase.sqlite', tempPath)
          await access(tempPath)
        } catch (error) {
          return refuse('Failed to extract sqlite db from backup', error)
        }
        if (this.isStopped) return STOPPED
        const oldBackupPath = this.backupPath()
        let oldLibraries: LibraryWithFolders[]
        try {
          oldLibraries = await this.ctx.libraries.getAllWithFolders()
          // Again, with no await before the copy: unpacking took a while.
          const started = this.runningTasks()
          if (started) return refuse(started)
          restoreDbFrom(this.ctx.deps().sqlite, tempPath, SERVER_VERSION)
        } catch (error) {
          return refuse((error as Error).message, error)
        }
        // At once: until then a request that saves the settings would write the old ones over the restored ones.
        failed = await this.resetAfterRestore(oldLibraries, oldBackupPath)
      } finally {
        await this.removeFiles(SQLITE_SUFFIXES.map((suffix) => tempPath + suffix))
      }
      logger.info('[BackupManager] Restored the database')

      const { metadataPath } = this.ctx.config
      const step = this.restoreStep(failed)
      let failedFiles = 0
      await step('metadata items folder', async () => void (failedFiles += await extractFolder(zip, 'metadata-items/', join(metadataPath, 'items'))))
      await step('metadata authors folder', async () => void (failedFiles += await extractFolder(zip, 'metadata-authors/', this.authorsPath())))
      if (failedFiles) failed.push(`metadata files (${failedFiles})`)
      // After the covers: a request in between would cache an old one again.
      await step('image cache', () => this.ctx.deps().areas.items.cache.purgeImages())
      return { ok: true, value: failed }
    } finally {
      await zip.close().catch(() => {})
    }
  }

  /** Why a restore cannot run now: a scan, download, encode, embed or quick match would write rows of the old database into the restored one. */
  private runningTasks(): string | null {
    const { tasks, scan } = this.ctx.ports()
    const titles = (tasks.tasksJSON() as TaskJSON[]).filter((task) => !task.isFinished).map((task) => task.title)
    if (scan.isScanningLibraryItem()) titles.push('Scanning a library item') // has no task
    if (!titles.length && this.ctx.deps().areas.metadata.isMatching()) titles.push('Matching library items') // only a match-all has a task
    return titles.length ? `Backup not applied: these tasks are still running: ${titles.join(', ')}. Wait for them to finish or cancel them, then try again.` : null
  }

  /** The restored backup folder can be one of another machine, and `start()` fails without one: then the folder in use stays, saved. */
  private async keepUsableBackupPath(oldPath: string, failed: string[]): Promise<void> {
    const path = this.backupPath()
    if (path === oldPath) return
    try {
      await mkdir(path, { recursive: true })
      await access(path, constants.W_OK | constants.X_OK)
    } catch (error) {
      logger.error(`[BackupManager] The restored backup path "${path}" cannot be used, keeping "${oldPath}"`, error)
      failed.push(`backup folder ("${path}" cannot be used here, still "${oldPath}")`)
      this.ctx.settings.serverSettings.backupPath = oldPath
      await this.ctx.settings.save()
    }
  }

  /** Runs one step after the database was replaced; a failure is logged and its name added to `failed`, and the next steps run. */
  private restoreStep(failed: string[]) {
    return async (name: string, run: () => unknown): Promise<void> => {
      try {
        await run()
      } catch (error) {
        logger.error(`[BackupManager] Backup applied, but this failed: ${name}`, error)
        failed.push(name)
      }
    }
  }

  /**
   * Resets everything in memory that came from the old database (P3-R9 (b); legacy reconnects, which covers the first two).
   * Kept, as legacy keeps them until they end or the server restarts: open playback and share sessions, streams, the download and
   * notification queues, and the JWT secret (P3-R22). Answers the names of the resets that failed.
   */
  private async resetAfterRestore(oldLibraries: LibraryWithFolders[], oldBackupPath: string): Promise<string[]> {
    const { ctx } = this
    const { areas, shares, sqlite } = ctx.deps()
    const { watcher, cron, realtime } = ctx.ports()
    const failed: string[] = []
    const step = this.restoreStep(failed)
    // Already here: an item scan that starts meanwhile looks up authors and series in it. Again below: the clean-up can remove some.
    await step('filter data', () => ctx.filterData.clear())
    await step('settings', () => ctx.settings.load())
    await step('users of open connections', () => realtime.usersChanged())
    await step('backup folder setting', () => this.keepUsableBackupPath(oldBackupPath, failed))
    await step('database cleanup', () => runStartupCleanup(ctx.db))
    await step('playback session cleanup', () => areas.playback.playbackSessions.removeShortSessions())
    await step('database statistics', () => sqlite.run('ANALYZE'))
    await step('OpenID client', () => areas.usersAuth.oidc.reset())
    await step('backup schedule', () => this.updateCronSchedule())
    await step('library watcher', async () => {
      for (const library of oldLibraries) watcher.removeLibrary(library)
      for (const library of await ctx.libraries.getAllWithFolders()) watcher.addLibrary(library)
    })
    await step('filter data', () => ctx.filterData.clear())
    await step('shares', () => shares.reload())
    await step('scheduled tasks', () => cron.reload())
    return failed
  }

  /** Legacy `uploadBackup`. Checked under a temporary name, so a rejected upload never touches a backup of the same name. */
  upload(file: UploadedFile): Promise<PortResult<BackupJSON[]>> {
    return this.exclusive(() => this.uploadNow(file))
  }

  private async uploadNow(file: UploadedFile): Promise<PortResult<BackupJSON[]>> {
    if (extname(file.name) !== EXTENSION) {
      logger.error(`[BackupManager] Invalid backup file uploaded "${file.name}"`)
      return { ok: false, status: 500, message: 'Invalid backup file' }
    }
    const backupPath = this.backupPath()
    const fullPath = join(backupPath, sanitizeFilename(file.name) as string)
    const tempPath = join(backupPath, `upload-${randomUUID()}.tmp`)
    const moveFailed = (error: unknown): PortResult<never> => {
      logger.error('[BackupManager] Failed to move backup file', fullPath, error)
      return { ok: false, status: 500, message: 'Failed to move backup file into backups directory' }
    }
    try {
      try {
        await file.mv(tempPath)
      } catch (error) {
        return moveFailed(error)
      }
      const { size, mtimeMs } = await getFileInfo(tempPath)
      const checked = await this.checkUpload(tempPath, fullPath, mtimeMs)
      if (!checked.ok) return checked
      const backup = checked.value
      backup.fileSize = size
      try {
        await rename(tempPath, fullPath)
      } catch (error) {
        return moveFailed(error)
      }
      // An entry of another id whose file was just replaced: removing it later would delete the new backup.
      this.backups = this.backups.filter((b) => b.fullPath !== fullPath || b.id === backup.id)
      if (this.backups.some((b) => b.id === backup.id)) logger.warn(`[BackupManager] Backup already exists with id ${backup.id} - overwriting`)
      this.addOrReplace(backup)
      return { ok: true, value: this.list() }
    } finally {
      await rm(tempPath, { force: true }).catch((error) => logger.error(`[BackupManager] Failed to remove rejected backup file "${tempPath}"`, error))
    }
  }

  /** The backup in the zip at `tempPath` as it will be listed under `fullPath`, or legacy's answer to a file that is none. */
  private async checkUpload(tempPath: string, fullPath: string, mtimeMs: number): Promise<PortResult<BackupJSON>> {
    let zip: Awaited<ReturnType<typeof readBackupZip>>
    try {
      zip = await readBackupZip(tempPath)
    } catch (error) {
      logger.error('[BackupManager] Failed to read backup file - backup might not be a valid .zip file', fullPath, error)
      return { ok: false, status: 400, message: 'Failed to read backup file - backup might not be a valid .zip file' }
    }
    if (!zip.hasDatabase) {
      const message = 'Invalid backup with no absdatabase.sqlite file - might be a backup created on an old Audiobookshelf server.'
      logger.error(`[BackupManager] ${message}`)
      return { ok: false, status: 500, message }
    }
    if (zip.detailsSize === null) {
      logger.error('[BackupManager] Invalid backup - missing details entry')
      return { ok: false, status: 400, message: 'Invalid backup file - missing details entry' }
    }
    if (!zip.details) {
      logger.error(`[BackupManager] Backup details entry too large: ${zip.detailsSize} bytes`)
      return { ok: false, status: 400, message: 'Invalid backup file - details entry too large' }
    }
    const backup = backupFromDetails(zip.details, fullPath, mtimeMs)
    if (!backup.serverVersion) {
      logger.error('[BackupManager] Invalid backup with no server version - might be a backup created before version 2.0.0')
      return { ok: false, status: 500, message: 'Invalid backup. Might be a backup created before version 2.0.0.' }
    }
    return { ok: true, value: backup }
  }

  /** Legacy `reload()`; the route has saved the new path in the settings. */
  async updatePath(_path: string): Promise<void> {
    logger.info(`[BackupManager] Reloading backups with backup path "${this.backupPath()}"`)
    await this.loadBackups()
    this.updateCronSchedule()
  }

  /** Legacy `scheduleCron()`. An invalid expression is logged. */
  private scheduleCron(): void {
    const { backupSchedule } = this.ctx.settings.serverSettings
    this.scheduleTask?.stop() // started twice: never two tasks
    if (!backupSchedule) {
      logger.info('[BackupManager] Auto Backups are disabled')
      return
    }
    try {
      this.scheduleTask = this.schedule(backupSchedule, () => this.runScheduledBackup())
    } catch (error) {
      logger.error(`[BackupManager] Failed to schedule backup cron ${backupSchedule}`, error)
    }
  }

  /** Legacy `updateCronSchedule()`. After an invalid expression the stopped task stays, so the next line says `Restarting`, as legacy's. */
  updateCronSchedule(): void {
    if (this.isStopped) return // a request that was still open
    const { backupSchedule } = this.ctx.settings.serverSettings
    if (!backupSchedule) {
      if (!this.scheduleTask) return
      logger.info('[BackupManager] Disabling backup schedule')
      this.scheduleTask.stop()
      this.scheduleTask = null
      return
    }
    logger.info(`[BackupManager] ${this.scheduleTask ? 'Restarting' : 'Starting'} backup schedule ${backupSchedule}`)
    this.scheduleCron()
  }

  /** Never rejects. Left out while the scheduled backup before it still waits, e.g. behind a long upload. */
  private async runScheduledBackup(): Promise<void> {
    if (this.scheduledWaiting) return
    this.scheduledWaiting = true
    void this.lastRun.then(() => (this.scheduledWaiting = false))
    try {
      await this.runBackup()
    } catch (error) {
      logger.error('[BackupManager] Scheduled backup failed', error)
    }
  }

  /** Legacy `runBackup()`: true on success. */
  runBackup(): Promise<boolean> {
    const run = this.lastRun.then(() => this.runBackupNow())
    this.lastRun = run.catch(() => {})
    return run
  }

  /**
   * Runs `job` after the backup, upload or apply before it. Stopped while it waits: 500 now, as `create()`, and it never runs.
   * Once begun it is waited for: the answer must say what happened.
   */
  private exclusive<T>(job: () => Promise<PortResult<T>>): Promise<PortResult<T>> {
    let state: 'waiting' | 'begun' | 'given up' = 'waiting'
    const run = this.lastRun.then((): Promise<PortResult<T>> | PortResult<T> => {
      if (this.isStopped || state === 'given up') return STOPPED
      state = 'begun'
      return job()
    })
    this.lastRun = run.catch(() => {})
    const stopped = this.stopped.promise.then((): Promise<PortResult<T>> | PortResult<T> => {
      if (state === 'begun') return run
      state = 'given up'
      return STOPPED
    })
    return Promise.race([run, stopped])
  }

  /** A failure is logged, sent as `onBackupFailed`, and leaves neither a partial file nor a changed older backup. */
  private async runBackupNow(): Promise<boolean> {
    if (this.isStopped) return false
    logger.info(`[BackupManager] Running Backup`)
    const backup = newBackup(this.backupPath(), this.now())
    const snapshotPath = join(this.ctx.config.configPath, `absdatabase.${backup.id}.sqlite`)
    // Zipped under another name, then renamed: a backup of the same minute stays whole until the new one is complete.
    const partPath = `${backup.fullPath}.tmp`
    let failure = '[BackupManager] Failed to backup sqlite db'
    try {
      await mkdir(this.authorsPath(), { recursive: true })
      await snapshotDb(this.ctx.config.dbPath, snapshotPath)
      failure = '[BackupManager] Backup Failed'
      await this.zipBackup(snapshotPath, partPath, backup)
      await rename(partPath, backup.fullPath)
    } catch (error) {
      logger.error(failure, error)
      this.notify((n) => n.onBackupFailed((error as Error).message || 'Unknown Error'))
      return false
    } finally {
      await this.removeFiles([snapshotPath, partPath])
    }

    logger.info(`[BackupManager] Backup successful ${backup.id}`)
    backup.fileSize = (await getFileInfo(backup.fullPath)).size
    this.addOrReplace(backup)

    const { backupsToKeep } = this.ctx.settings.serverSettings
    const removeOldest = this.backups.length > (backupsToKeep || 2)
    if (removeOldest) {
      this.backups.sort((a, b) => a.createdAt - b.createdAt)
      const oldest = this.backups.shift()!
      logger.debug(`[BackupManager] Removing old backup ${oldest.id}`)
      await this.removeBackup(oldest)
    }

    const count = this.backups.length
    this.notify((n) => n.onBackupCompleted({ ...backup, fileSize: backup.fileSize! }, count, removeOldest))
    return true
  }

  /** Legacy `zipBackup`: the snapshot, `/metadata/items`, `/metadata/authors` and the details into `outPath`. Rejects once the file is closed. */
  private async zipBackup(snapshotPath: string, outPath: string, backup: BackupJSON): Promise<void> {
    const maxBytes = (this.ctx.settings.serverSettings.maxBackupSize || Infinity) * 1000 * 1000 * 1000
    const output = createWriteStream(outPath)
    const archive = new ZipArchive({ zlib: { level: 9 } })
    try {
      await new Promise<void>((resolve, reject) => {
        output.on('close', resolve)
        output.on('error', reject)
        archive.on('warning', (error) => {
          if (error.code === 'ENOENT') {
            logger.warn(`[BackupManager] Archiver warning: ${error.message}`)
          } else {
            logger.error(`[BackupManager] Archiver error: ${error.message}`)
            reject(error)
          }
        })
        archive.on('error', (error) => {
          logger.error(`[BackupManager] Archiver error: ${error.message}`)
          reject(error)
        })
        archive.on('progress', ({ fs }) => {
          if (fs.processedBytes <= maxBytes) return
          logger.error(`[BackupManager] Archiver is too large - aborting to prevent endless loop, Bytes Processed: ${fs.processedBytes}`)
          reject(new Error('Backup too large'))
        })

        archive.pipe(output)
        archive.file(snapshotPath, { name: 'absdatabase.sqlite' })
        archive.directory(join(this.ctx.config.metadataPath, 'items'), 'metadata-items')
        archive.directory(this.authorsPath(), 'metadata-authors')
        archive.append(detailsString(backup), { name: 'details' })
        archive.finalize().catch(reject)
      })
    } catch (error) {
      archive.abort()
      // Closed before the caller removes it, so nothing is written afterwards.
      if (!output.closed) await new Promise((resolve) => output.once('close', resolve).destroy())
      throw error
    }
    logger.info('[BackupManager]', `${archive.pointer()} total bytes`)
  }

  private async removeBackup(backup: BackupJSON): Promise<void> {
    try {
      logger.debug(`[BackupManager] Removing Backup "${backup.fullPath}"`)
      await rm(backup.fullPath, { force: true })
      this.backups = this.backups.filter((b) => b.id !== backup.id)
      logger.info(`[BackupManager] Backup "${backup.id}" Removed`)
    } catch (error) {
      logger.error(`[BackupManager] Failed to remove backup`, error)
    }
  }

  private async removeFiles(paths: string[]): Promise<void> {
    for (const path of paths) await rm(path, { force: true }).catch((error) => logger.error(`[BackupManager] Failed to remove "${path}"`, error))
  }

  /** Temporary files of a process that ended during a backup, an upload or an apply: the files in `folder` named exactly like ours. */
  private async removeLeftovers(folder: string, ours: RegExp): Promise<void> {
    try {
      for (const entry of await readdir(folder, { withFileTypes: true })) {
        if (!entry.isFile() || !ours.test(entry.name)) continue
        const path = join(folder, entry.name)
        await rm(path, { force: true })
        logger.info(`[BackupManager] Removed leftover temporary file "${path}"`)
      }
    } catch (error) {
      logger.error('[BackupManager] Failed to remove leftover temporary files', error)
    }
  }

  private async loadBackups(): Promise<void> {
    this.backups = []
    const backupPath = this.backupPath()
    try {
      // Node's readdir sorts by name (libuv), Bun's does not: the list is oldest first, and the first of two equal ids wins.
      for (const filename of (await readdir(backupPath)).sort()) {
        if (!filename.endsWith(EXTENSION)) continue
        const fullPath = join(backupPath, filename)
        const details = await this.readDetails(fullPath)
        if (!details) continue

        const { size, mtimeMs } = await getFileInfo(fullPath)
        const backup = backupFromDetails(details, fullPath, mtimeMs)
        if (!backup.serverVersion) {
          // Backups before v2
          logger.error(`[BackupManager] Old unsupported backup was found "${backup.filename}"`)
        } else if (!backup.key) {
          logger.warn(`[BackupManager] Old unsupported backup was found "${backup.filename}" (pre sqlite migration)`)
        }
        backup.fileSize = size
        if (this.backups.some((b) => b.id === backup.id)) {
          logger.warn(`[BackupManager] Backup already loaded with id ${backup.id} - ignoring`)
        } else {
          this.backups.push(backup)
        }
        logger.debug(`[BackupManager] Backup found "${backup.id}"`)
      }
      logger.info(`[BackupManager] ${this.backups.length} Backups Found`)
    } catch (error) {
      logger.error('[BackupManager] Failed to load backups', error)
    }
  }

  /** The lines of the zip's `details` entry, or null (logged) for a file that is not a usable backup. */
  private async readDetails(fullPath: string): Promise<string[] | null> {
    try {
      const { detailsSize, details } = await readBackupZip(fullPath)
      if (detailsSize === null) logger.error(`[BackupManager] Backup "${fullPath}" missing details entry - skipping`)
      else if (!details) logger.error(`[BackupManager] Backup "${fullPath}" details entry too large (${detailsSize} bytes) - skipping`)
      return details
    } catch (error) {
      logger.error(`[BackupManager] Failed to unzip backup "${fullPath}"`, error)
      return null
    }
  }

  private addOrReplace(backup: BackupJSON): void {
    const index = this.backups.findIndex((b) => b.id === backup.id)
    if (index >= 0) this.backups.splice(index, 1, backup)
    else this.backups.push(backup)
  }

  /** Not awaited, as legacy; caught, because an unhandled rejection ends the process. */
  private notify(send: (notifications: ReturnType<PortContext['ports']>['notifications']) => Promise<void>): void {
    send(this.ctx.ports().notifications).catch((error) => logger.error('[BackupManager] Failed to send backup notification', error))
  }

  private authorsPath(): string {
    return join(this.ctx.config.metadataPath, 'authors')
  }
}
