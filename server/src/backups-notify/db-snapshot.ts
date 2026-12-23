import { rm } from 'node:fs/promises'
import { logger } from '../lib/logger'

/**
 * A consistent copy of the live database at `outPath` (legacy: node-sqlite3's online backup, `BackupManager.backupSqliteDb`;
 * here `VACUUM INTO` in a worker, P3-R10). Resolves `outPath`; rejects `Backup timed out` or the SQLite message, and then
 * leaves no file (after a timeout: once the worker has closed).
 */
export async function snapshotDb(dbPath: string, outPath: string, timeoutMs = 120_000): Promise<string> {
  // `VACUUM INTO` refuses an existing file; legacy's backup overwrites a leftover.
  await rm(outPath, { force: true })
  const worker = new Worker(new URL('./db-snapshot-worker.ts', import.meta.url))
  const closed = new Promise((resolve) => worker.addEventListener('close', resolve, { once: true }))
  let timer: ReturnType<typeof setTimeout> | undefined
  let timedOut = false
  try {
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => {
        timedOut = true
        logger.error('[BackupManager] Backup sqlite timed out')
        reject(new Error('Backup timed out'))
      }, timeoutMs)
      worker.onmessage = ({ data }: MessageEvent<{ ok: true } | { ok: false; message: string }>) => (data.ok ? resolve() : reject(new Error(data.message)))
      worker.onerror = (event) => reject(new Error(event.message))
      worker.postMessage({ dbPath, outPath })
    }).finally(() => {
      clearTimeout(timer)
      worker.terminate()
    })
    return outPath
  } catch (error) {
    // Only a closed worker cannot create the file any more. After a timeout that is not awaited: a terminated worker closes when
    // its SQLite statement ends, which may be long after the limit.
    const removed = closed.then(() => rm(outPath, { force: true }))
    if (timedOut) {
      removed.then(
        () => logger.info(`[BackupManager] Timed out sqlite backup ended, "${outPath}" removed`),
        (e) => logger.error(`[BackupManager] Failed to remove "${outPath}"`, e)
      )
    } else await removed
    throw error
  }
}
