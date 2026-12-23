// File steps shared by the encode and the embed: a kill, a full disk or an odd mount must never cost the user an audio file.
import { constants, existsSync } from 'node:fs'
import { chmod, chown, copyFile, realpath, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { copyFileOver } from '../lib/file-ops'
import { logger } from '../lib/logger'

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
 * Copies an original to the item cache as `<uuid>.partial`, renamed to `dest` once complete: a stop or a crash never leaves half a file
 * that looks like a backup. A mount that refuses the final chmod has the whole file already, so that is only logged.
 */
export async function copyBackup(src: string, dest: string, logPrefix: string): Promise<void> {
  const partial = join(dirname(dest), `${crypto.randomUUID()}.partial`)
  try {
    await copyFileOver(src, partial).catch((error: NodeJS.ErrnoException) => {
      if (error.syscall !== 'chmod') throw error
      logger.error(`${logPrefix} Failed to set the mode of "${dest}"`, error)
    })
    await rename(partial, dest)
  } catch (error) {
    await rm(partial, { force: true }).catch(() => {})
    throw error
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
 */
export async function replaceOriginal(src: string, original: string): Promise<void> {
  const target = await realpath(original)
  try {
    await takePlaceOf(target, src)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
    const copy = freePath(join(dirname(target), basename(src)))
    try {
      await copyFile(src, copy, constants.COPYFILE_EXCL)
      await takePlaceOf(target, copy)
    } catch (copyError) {
      await rm(copy, { force: true })
      throw copyError
    }
    await rm(src, { force: true })
  }
}
