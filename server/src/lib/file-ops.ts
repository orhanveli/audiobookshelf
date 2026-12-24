// Legacy utils/fileUtils.js `isWritable` (:468-478), and fs-extra's file copy.
import { createReadStream, createWriteStream } from 'node:fs'
import { chmod, copyFile, lstat, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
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

/** express-fileupload's `moveFile`: when the rename fails, for any reason, the bytes go into `dest` in place. */
export async function moveFile(src: string, dest: string): Promise<void> {
  try {
    await rename(src, dest)
  } catch {
    // Legacy always streams; `copyFile` is faster, but some network mounts refuse it (EPERM).
    await copyFile(src, dest).catch(() => pipeline(createReadStream(src), createWriteStream(dest)))
    await unlink(src)
  }
}
