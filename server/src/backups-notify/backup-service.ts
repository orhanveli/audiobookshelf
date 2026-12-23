import { ZipArchive } from 'archiver'
import { randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { access, mkdir, readdir, rename, rm, stat } from 'node:fs/promises'
import { extname, join } from 'node:path'
import type { BackgroundService } from '../background'
import type { UploadedFile } from '../lib/http-types'
import { logger } from '../lib/logger'
import { sanitizeFilename } from '../lib/upload-path'
import { type BackupPort, PortNotReadyError, type PortResult } from '../ports'
import type { PortContext } from '../ports/context'
import { type BackupJSON, backupFromDetails, detailsString, newBackup } from './backup'
import { readBackupZip } from './backup-zip'
import { snapshotDb } from './db-snapshot'

const EXTENSION = '.audiobookshelf'
/** The temporary names of `upload` and `runBackupNow`: `upload-<uuid>.tmp` and `<id>.audiobookshelf.tmp`. */
const TEMP_FILE = /^(upload-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}|\d{4}-\d{2}-\d{2}T\d{4}\.audiobookshelf)\.tmp$/

/** Size (0 when the file cannot be read, legacy `fileUtils.getFileSize`) and time (then now: never taken for the oldest). */
const getFileInfo = (path: string): Promise<{ size: number; mtimeMs: number }> => stat(path).catch(() => ({ size: 0, mtimeMs: Date.now() }))

/** Legacy `BackupManager` (`managers/BackupManager.js`). */
export class BackupService implements BackupPort, BackgroundService {
  private backups: BackupJSON[] = []
  /** The last run, settled or not: runs go one after the other (same minute, same file names). */
  private lastRun: Promise<unknown> = Promise.resolve()
  /** Resolved by `stop()`, for the `create()` calls still waiting. */
  private stopped = Promise.withResolvers<false>()
  private isStopped = false
  private readonly now: () => Date

  constructor(
    private readonly ctx: PortContext,
    opts: { now?: () => Date } = {}
  ) {
    this.now = opts.now ?? (() => new Date())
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
    await this.removeLeftovers(path)
    await this.loadBackups()
  }

  /**
   * A running backup is left as legacy leaves it on exit, queued ones do not start. Waiting `create()` calls answer 500 now:
   * the HTTP server closes only when its open requests end, and a long backup would outlast the shutdown timeout.
   */
  stop(): Promise<void> {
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

  apply(_id: string): Promise<PortResult> {
    return Promise.reject(new PortNotReadyError('backups', 'apply'))
  }

  /** Legacy `uploadBackup`. Checked under a temporary name, so a rejected upload never touches a backup of the same name. */
  async upload(file: UploadedFile): Promise<PortResult<BackupJSON[]>> {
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

  /** The schedule arrives with BN6. */
  updateCronSchedule(): void {}

  /** Legacy `runBackup()`: true on success. */
  runBackup(): Promise<boolean> {
    const run = this.lastRun.then(() => this.runBackupNow())
    this.lastRun = run
    return run
  }

  /** Never rejects: a failure is logged, sent as `onBackupFailed`, and leaves neither a partial file nor a changed older backup. */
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
      for (const path of [snapshotPath, partPath]) {
        await rm(path, { force: true }).catch((error) => logger.error(`[BackupManager] Failed to remove "${path}"`, error))
      }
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

  /** Temporary files of a process that ended during a backup or an upload. */
  private async removeLeftovers(backupPath: string): Promise<void> {
    await this.lastRun // started again after `stop()`: that backup still writes its file
    try {
      for (const entry of await readdir(backupPath, { withFileTypes: true })) {
        if (!entry.isFile() || !TEMP_FILE.test(entry.name)) continue
        const path = join(backupPath, entry.name)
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
