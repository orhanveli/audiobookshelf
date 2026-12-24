// Legacy utils/fileUtils.js `isWritable` (:468-478), and fs-extra's file copy.
import { createReadStream, createWriteStream } from 'node:fs'
import { chmod, chown, copyFile, lstat, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { logger } from './logger'

/** Writes and removes `<directory>/.accessTest` (legacy without the dot, which keeps scans off it); legacy's way because `fs.access(W_OK)` fails on Windows. */
export async function isWritable(directory: string): Promise<boolean> {
  try {
    const accessTestFile = join(directory, '.accessTest')
    await writeFile(accessTestFile, '')
    await rm(accessTestFile, { force: true })
    return true
  } catch (err) {
    logger.info(`[fileUtils] Directory is not writable "${directory}"`, err)
    return false
  }
}

/**
 * fs-extra `copy(src, dest)` of one file, which overwrites (`libs/fsExtra/copy/copy.js`): an existing `dest` is removed first, so a
 * symlink there is replaced and not followed; `dest` gets `src`'s mode. A symlink as `src` is followed (fs-extra copies the link).
 */
export async function copyFileOver(src: string, dest: string): Promise<void> {
  const srcStat = await stat(src, { bigint: true })
  const destStat = await lstat(dest, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (destStat) {
    if (destStat.ino === srcStat.ino && destStat.dev === srcStat.dev) throw new Error('Source and destination must not be the same.')
    if (destStat.isDirectory()) throw new Error(`Cannot overwrite directory '${dest}' with non-directory '${src}'.`)
    await unlink(dest)
  }
  try {
    await copyFile(src, dest)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error
    // Some network mounts refuse copyFile: stream the bytes.
    try {
      await pipeline(createReadStream(src), createWriteStream(dest))
    } catch (streamError) {
      await unlink(dest).catch(() => {})
      throw streamError
    }
  }
  await chmod(dest, Number(srcStat.mode) & 0o7777)
}

/** Renames `file` over `target` with `target`'s owner and mode, as far as the mount and the user allow. */
export async function takePlaceOf(target: string, file: string): Promise<void> {
  const [old, own] = await Promise.all([stat(target), stat(file)])
  const refused = (error: unknown) => logger.warn(`[fileUtils] Failed to keep the owner or mode of "${target}"`, error)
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
 * express-fileupload's `moveFile`: when the rename fails (another volume, a mount that refuses it), the bytes are copied into `dest`.
 * Unlike there, only into a `dest` that is missing or empty (a reserved name, or a mount that removed it before the rename failed): the
 * copy can fail halfway, so a file with content is either replaced as a whole (`takePlaceOf`) or left as it is.
 */
export async function moveFile(src: string, dest: string): Promise<void> {
  const statDest = () =>
    stat(dest).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
  try {
    await ((await statDest()) ? takePlaceOf(dest, src) : rename(src, dest))
  } catch (error) {
    await stat(src) // a missing source must not empty `dest`
    const left = await statDest()
    if (left && !(left.isFile() && left.size === 0)) throw error
    // Legacy always streams; `copyFile` is faster, but some network mounts refuse it (EPERM).
    await copyFile(src, dest).catch(() => pipeline(createReadStream(src), createWriteStream(dest)))
    await unlink(src)
  }
}
