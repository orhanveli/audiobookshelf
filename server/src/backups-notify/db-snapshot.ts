import { rm } from 'node:fs/promises'

/**
 * A consistent copy of the live database at `outPath` (legacy: node-sqlite3's online backup, `BackupManager.backupSqliteDb`;
 * here `VACUUM INTO` in a worker, P3-R10). Resolves `outPath`; rejects `Backup timed out` or the SQLite message, and then
 * leaves no file.
 */
export async function snapshotDb(dbPath: string, outPath: string, timeoutMs = 120_000): Promise<string> {
  // `VACUUM INTO` refuses an existing file; legacy's backup overwrites a leftover.
  await rm(outPath, { force: true })
  const worker = new Worker(new URL('./db-snapshot-worker.ts', import.meta.url))
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Backup timed out')), timeoutMs)
      worker.onmessage = ({ data }: MessageEvent<{ ok: true } | { ok: false; message: string }>) => (data.ok ? resolve() : reject(new Error(data.message)))
      worker.onerror = (event) => reject(new Error(event.message))
      worker.postMessage({ dbPath, outPath })
    })
    return outPath
  } catch (error) {
    await rm(outPath, { force: true })
    throw error
  } finally {
    clearTimeout(timer)
    worker.terminate()
  }
}
