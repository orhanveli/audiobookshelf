// Files the server is still writing into a folder of the user's: under a name that scans and the watcher ignore and that nobody else uses.
import { lstat, readdir, realpath, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { logger } from './logger'

/** The names `crypto.randomUUID()` makes. Decides what is deleted: here, in the item cache and for the stream folders. */
export const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const PARTIAL = '.partial'

/** By name, which is unique: one folder can have several paths. */
const inUse = new Set<string>()

const isLeftover = (name: string): boolean => name.startsWith('.') && name.endsWith(PARTIAL) && UUID_V4.test(name.slice(1, -PARTIAL.length)) && !inUse.has(name)

/**
 * Hands `write` a new path `.<uuid>.partial` in `dir`. What is there when `write` ends is removed, so a finished file must have
 * been renamed by then. Only a crash, or a shutdown that gives up, leaves one: `removePartials` deletes it later. So such a file
 * must never be the only copy: rename it before anything happens to the file it replaces.
 */
export async function withPartial<T>(dir: string, write: (partial: string) => Promise<T>): Promise<T> {
  const name = `.${crypto.randomUUID()}${PARTIAL}`
  const partial = join(dir, name)
  inUse.add(name)
  try {
    return await write(partial)
  } finally {
    await rm(partial, { force: true }).catch((error) => logger.error(`[partialFiles] Failed to remove "${partial}"`, error))
    inUse.delete(name)
  }
}

/** Removes what a crash left of `withPartial` directly in `dir`, by its exact name. Never rejects. */
export async function removePartials(dir: string): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true }).catch((error) => {
    logger.warn(`[partialFiles] Failed to read "${dir}"`, error)
    return []
  })
  for (const { name, isFile } of entries.map((entry) => ({ name: entry.name, isFile: entry.isFile() }))) {
    const path = join(dir, name)
    if (!isFile || !isLeftover(name)) continue
    logger.info(`[partialFiles] Removing unfinished file "${path}"`)
    await rm(path, { force: true }).catch((error) => logger.error(`[partialFiles] Failed to remove "${path}"`, error))
  }
}

/** `removePartials` in the folders of `files`, and of the files that symlinks among them point to. */
export async function removePartialsNextTo(files: string[]): Promise<void> {
  const folders = await Promise.all(files.map((file) => realpath(file).then(dirname, () => dirname(file))))
  for (const folder of new Set(folders)) await removePartials(folder)
}

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Removes the leftovers among `paths`, the files a library scan has listed. Only those that have not changed for a day: another server
 * may be writing into the same library. Never rejects; a read-only library is a warning.
 */
export async function removeOldPartials(paths: string[]): Promise<void> {
  for (const path of paths) {
    if (!isLeftover(basename(path))) continue
    try {
      const stats = await lstat(path)
      // ctime too: a copy can keep the mtime of its source.
      if (!stats.isFile() || Date.now() - Math.max(stats.mtimeMs, stats.ctimeMs) < DAY_MS) continue
      await rm(path, { force: true })
      logger.info(`[partialFiles] Removed unfinished file "${path}"`)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') logger.warn(`[partialFiles] Failed to remove unfinished file "${path}": ${(error as Error).message}`)
    }
  }
}
