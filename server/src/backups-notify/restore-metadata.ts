import { randomUUID } from 'node:crypto'
import { lstat, mkdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { logger } from '../lib/logger'
import type StreamZip from '../lib/node-stream-zip.cjs'

/** Makes the folder `parts` below `root`, which exists. A symlink on the way is refused: writing through it would leave `root`. */
async function makeFolder(root: string, parts: string[]): Promise<string> {
  let path = root
  for (const part of parts) {
    path = join(path, part)
    await mkdir(path).catch((error) => {
      if (error.code !== 'EEXIST') throw error
    })
    if (!(await lstat(path)).isDirectory()) throw new Error(`"${path}" is not a folder`)
  }
  return path
}

/**
 * Unpacks the entries under `prefix` (`metadata-items/`) into `targetDir`, over the files there; others stay, as in legacy.
 * Entry names are untrusted: the zip reader refuses a zip with a `..` or absolute one, and here no symlink inside `targetDir` is
 * followed or replaced. An entry that fails is logged and leaves the file on disk as it was. Answers how many failed.
 */
export async function extractFolder(zip: StreamZip.async, prefix: string, targetDir: string): Promise<number> {
  await mkdir(targetDir, { recursive: true })
  let failed = 0
  for (const [name, entry] of Object.entries(await zip.entries())) {
    if (!name.startsWith(prefix)) continue
    try {
      const parts = name.slice(prefix.length).split('/').filter((part) => part && part !== '.')
      if (entry.isDirectory) {
        await makeFolder(targetDir, parts)
        continue
      }
      const file = parts.pop()
      if (!file) throw new Error('Not a file name')
      const folder = await makeFolder(targetDir, parts)
      const path = join(folder, file)
      if (await lstat(path).then((stats) => stats.isSymbolicLink(), () => false)) throw new Error(`"${path}" is a symlink`)
      // Renamed when complete, so a failure does not cost the file that is there.
      const tempPath = join(folder, `restore-${randomUUID()}.tmp`)
      try {
        await zip.extract(name, tempPath)
        await rename(tempPath, path)
      } catch (error) {
        await rm(tempPath, { force: true })
        throw error
      }
    } catch (error) {
      failed++
      logger.error(`[BackupManager] Failed to restore "${name}"`, error)
    }
  }
  return failed
}
