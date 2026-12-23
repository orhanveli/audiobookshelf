import { ZipArchive } from 'archiver'
import { createWriteStream } from 'node:fs'
import { access, mkdir, readdir, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { BackgroundService } from '../background'
import type { UploadedFile } from '../lib/http-types'
import { logger } from '../lib/logger'
import StreamZip from '../lib/node-stream-zip.cjs'
import { type BackupPort, PortNotReadyError, type PortResult } from '../ports'
import type { PortContext } from '../ports/context'
import { type BackupJSON, backupFromDetails, detailsString, newBackup } from './backup'
import { snapshotDb } from './db-snapshot'

const EXTENSION = '.audiobookshelf'
const MAX_DETAILS_SIZE = 1024 * 1024

/** Legacy `fileUtils.getFileSize`: 0 when the file cannot be read. */
const getFileSize = (path: string): Promise<number> =>
  stat(path).then(
    (s) => s.size,
    () => 0
  )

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

  upload(_file: UploadedFile): Promise<PortResult<unknown[]>> {
    return Promise.reject(new PortNotReadyError('backups', 'upload'))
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
    backup.fileSize = await getFileSize(backup.fullPath)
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

        const backup = backupFromDetails(details, fullPath)
        if (!backup.serverVersion) {
          // Backups before v2
          logger.error(`[BackupManager] Old unsupported backup was found "${backup.filename}"`)
        } else if (!backup.key) {
          logger.warn(`[BackupManager] Old unsupported backup was found "${backup.filename}" (pre sqlite migration)`)
        }
        backup.fileSize = await getFileSize(fullPath)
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
    const zip = new StreamZip.async({ file: fullPath })
    try {
      const entry = (await zip.entries())['details']
      if (!entry) {
        logger.error(`[BackupManager] Backup "${fullPath}" missing details entry - skipping`)
        return null
      }
      if (entry.size > MAX_DETAILS_SIZE) {
        logger.error(`[BackupManager] Backup "${fullPath}" details entry too large (${entry.size} bytes) - skipping`)
        return null
      }
      return (await zip.entryData('details')).toString('utf8').split('\n')
    } catch (error) {
      logger.error(`[BackupManager] Failed to unzip backup "${fullPath}"`, error)
      return null
    } finally {
      await zip.close().catch(() => {})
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
