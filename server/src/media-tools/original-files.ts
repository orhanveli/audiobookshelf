// File steps shared by the encode and the embed: a kill, a full disk or an odd mount must never cost the user an audio file.
import { closeSync, constants, existsSync, openSync } from 'node:fs'
import { chmod, chown, copyFile, link, lstat, readdir, realpath, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { copyFileOver } from '../lib/file-ops'
import { logger } from '../lib/logger'
import { UUID_V4, withPartial } from '../lib/partial-files'
import { fitFilename } from '../lib/upload-path'

/** Library or item cache may be on a case-insensitive mount (SMB share): paths that differ only in case count as one file. */
export const samePath = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** `<base><suffix><ext>` in the same folder. */
export const withSuffix = (path: string, suffix: string) => path.slice(0, path.length - extname(path).length) + suffix + extname(path)

/** `path`, or the first of `<base> (2)<ext>`, `<base> (3)<ext>`, ... that is not taken. */
export function freePath(path: string, isTaken: (path: string) => boolean = existsSync): string {
  let free = path
  for (let n = 2; isTaken(free); n++) free = withSuffix(path, ` (${n})`)
  return free
}

/**
 * Creates `path`, or the first `<base> (2)<ext>`, ... that no file has, as an empty file and answers it. The name is taken from then on:
 * a backup never gets it, and a file that has it is never the caller's to replace. Synchronous, so that a task can carry the name from its start.
 */
export const reserveFile = (path: string): string =>
  freePath(path, (candidate) => {
    try {
      closeSync(openSync(candidate, 'wx'))
      return false
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return true
      throw error
    }
  })

/** Both names are proven to be links to one file. False on any doubt (a failing stat, another file, a link count of 1). */
async function areLinked(a: string, b: string): Promise<boolean> {
  try {
    const [one, other] = await Promise.all([lstat(a, { bigint: true }), lstat(b, { bigint: true })])
    return one.ino === other.ino && one.dev === other.dev && one.nlink > 1n && other.nlink > 1n
  } catch {
    return false
  }
}

/**
 * Moves `file` to `path`, or to the first `<base> (2)<ext>`, ... that no file in the folder has (compared without case), and answers that
 * path. Never replaces a file, also not one that appears meanwhile (an encode and an embed of one book share the folder): a hard link
 * fails on an existing name. Only on a mount without hard links the name is checked, then renamed to.
 */
export async function placeBackup(file: string, path: string): Promise<string> {
  const refused = new Set<string>()
  for (;;) {
    const names = new Set((await readdir(dirname(path))).map((name) => name.toLowerCase()))
    const free = freePath(path, (candidate) => refused.has(candidate) || names.has(basename(candidate).toLowerCase()))
    try {
      await link(file, free)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        refused.add(free)
        continue
      }
      await rename(file, free)
      return free
    }
    try {
      await rm(file)
    } catch (error) {
      // A network mount may have removed the file all the same: `free` is then the only copy.
      if (await areLinked(file, free)) {
        await rm(free) // else a later write to the library file would change its backup too
        throw error
      }
      logger.warn(`[original-files] Removing "${file}" failed, its backup "${free}" is kept`, error)
    }
    return free
  }
}

/**
 * Copies an original to `path` in the item cache (`placeBackup`), as `<uuid>.partial` until it is complete: a stop or a crash never leaves
 * half a file that looks like a backup. A mount that refuses the final chmod has the whole file already, so that is only logged.
 */
export async function copyBackup(src: string, path: string, logPrefix: string): Promise<string> {
  const partial = join(dirname(path), `${crypto.randomUUID()}.partial`)
  try {
    await copyFileOver(src, partial).catch((error: NodeJS.ErrnoException) => {
      if (error.syscall !== 'chmod') throw error
      logger.error(`${logPrefix} Failed to set the mode of the backup of "${src}"`, error)
    })
    return await placeBackup(partial, path)
  } catch (error) {
    await rm(partial, { force: true }).catch(() => {})
    throw error
  }
}

const isPartialBackup = (name: string) => name.endsWith('.partial') && UUID_V4.test(name.slice(0, -'.partial'.length))

/** Startup: removes what a crash or a shutdown left of `copyBackup`, by its exact name, directly in the item folders of `itemsCachePath`. Never rejects. */
export async function removePartialBackups(itemsCachePath: string): Promise<void> {
  const list = (path: string) =>
    readdir(path, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') logger.error(`[original-files] Failed to read "${path}"`, error)
      return []
    })
  for (const folder of await list(itemsCachePath)) {
    if (!folder.isDirectory()) continue // also false for a symlink
    const folderPath = join(itemsCachePath, folder.name)
    for (const entry of await list(folderPath)) {
      if (!entry.isFile() || !isPartialBackup(entry.name)) continue
      const path = join(folderPath, entry.name)
      logger.info(`[original-files] Removing unfinished backup "${path}"`)
      await rm(path, { force: true }).catch((error) => logger.error(`[original-files] Failed to remove "${path}"`, error))
    }
  }
}

/** Renames `file` over `target` with `target`'s owner and mode, as far as the mount and the user allow. */
async function takePlaceOf(target: string, file: string): Promise<void> {
  const [old, own] = await Promise.all([stat(target), stat(file)])
  const refused = (error: unknown) => logger.warn(`[ffmpegHelpers] Failed to keep the owner or mode of "${target}"`, error)
  if (old.uid !== own.uid || old.gid !== own.gid) {
    // Only root may give a file away; anyone may hand it to a group of theirs.
    await chown(file, old.uid, old.gid)
      .catch(() => chown(file, own.uid, old.gid))
      .catch(refused)
  }
  await chmod(file, old.mode & 0o7777).catch(refused)
  await rename(file, target)
}

/**
 * Puts the complete file `src` in the place of `original` by a rename, so `original` is whole at every moment. A symlink stays, the
 * file it points to is replaced; when that is on another volume, `src` is first copied next to it.
 * Scans and the watcher ignore the copy: `.<uuid>.partial`, then `.<name of src>` once it is complete. A mount can remove the target and fail
 * the rename, so nothing ever deletes the complete copy that a crash leaves in that moment.
 */
export async function replaceOriginal(src: string, original: string): Promise<void> {
  const target = await realpath(original)
  try {
    await takePlaceOf(target, src)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
    const ext = extname(src)
    const copy = freePath(join(dirname(target), fitFilename(`.${basename(src, ext).replace(/^\./, '')}`, ext)))
    await withPartial(dirname(target), async (partial) => {
      await copyFile(src, partial, constants.COPYFILE_EXCL)
      await rename(partial, copy)
    })
    try {
      await takePlaceOf(target, copy)
    } catch (copyError) {
      await rm(copy, { force: true })
      throw copyError
    }
    await rm(src, { force: true })
  }
}
