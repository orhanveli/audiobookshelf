import { access, mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { logger } from '../../lib/logger'
import type { Plan3Ports } from '../../ports'
import type { SettingsService } from '../settings'

/** Legacy `Backup.toJSON()`, as `BackupPort.list()` gives it; the routes read `id` and `filename`. */
export interface BackupJSON {
  id: string
  filename: string
  fullPath: string
}

/** A route answer: a text body, or legacy's `sendStatus` when `message` is absent. */
export interface Answer {
  status: 200 | 400
  message?: string
}

/** Legacy `BackupController` work that is not `BackupManager`'s (that half is Plan 3's `BackupPort`). */
export class BackupsService {
  constructor(private readonly deps: { settings: SettingsService; ports: Plan3Ports; backupPathOverride?: string }) {}

  /** Legacy `BackupController.middleware`'s `:id` lookup. */
  find(id: string): BackupJSON | undefined {
    return (this.deps.ports.backups.list() as BackupJSON[]).find((b) => b.id === id)
  }

  /**
   * Legacy `BackupController.updatePath`: validate, create the folder (one level, `fs.mkdir`), save the setting, then
   * `BackupManager.reload()` (the port's `updatePath`). Linux only: legacy's `filePathToPOSIX` changes nothing off Windows.
   */
  async updatePath(path: unknown): Promise<Answer> {
    const { settings, ports, backupPathOverride } = this.deps
    if (typeof path !== 'string' || !path.trim()) {
      logger.error('[BackupController] Update backup path invalid')
      return { status: 400, message: 'Invalid request body. Must include path.' }
    }
    const newBackupPath = resolve(path)
    const current = ports.backups.backupPath()
    if (newBackupPath === current) {
      logger.debug(`[BackupController] Backup path unchanged: ${newBackupPath}`)
      return { status: 200, message: 'Backup path unchanged' }
    }
    logger.info(`[BackupController] Updating backup path to "${newBackupPath}" from "${current}"`)
    if (backupPathOverride) {
      logger.warn(`[BackupController] Backup path is set in environment variable BACKUP_PATH. Backup path will be reverted on server restart.`)
    }
    try {
      const exists = await access(newBackupPath).then(
        () => true,
        () => false
      )
      if (!exists) await mkdir(newBackupPath)
    } catch (error) {
      logger.error(`[BackupController] updatePath: Failed to ensure backup path "${newBackupPath}"`, error)
      return { status: 400, message: `Invalid backup path "${path}"` }
    }
    settings.serverSettings.backupPath = newBackupPath
    await settings.save()
    await ports.backups.updatePath(newBackupPath)
    return { status: 200 }
  }
}
