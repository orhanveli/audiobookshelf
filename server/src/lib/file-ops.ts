// Legacy utils/fileUtils.js `isWritable` (:468-478) and `copyToExisting` (:556-589), and fs-extra's file copy.
import { createReadStream, createWriteStream } from 'node:fs'
import { chmod, copyFile, lstat, rm, stat, unlink, writeFile } from 'node:fs/promises'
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

/** Overwrites `destPath` in place (flags 'w'), so it keeps its inode and mode. As legacy, `destPath` is truncated before a missing `srcPath` rejects. */
export function copyToExisting(srcPath: string, destPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const readStream = createReadStream(srcPath)
    const writeStream = createWriteStream(destPath, { flags: 'w' })
    readStream.pipe(writeStream)

    writeStream.on('finish', () => {
      logger.debug(`[copyToExisting] Successfully copied file from ${srcPath} to ${destPath}`)
      resolve()
    })
    readStream.on('error', (error) => {
      logger.error(`[copyToExisting] Error reading from source file ${srcPath}: ${error.message}`)
      readStream.close()
      writeStream.close()
      reject(error)
    })
    writeStream.on('error', (error) => {
      logger.error(`[copyToExisting] Error writing to destination file ${destPath}: ${error.message}`)
      readStream.close()
      writeStream.close()
      reject(error)
    })
  })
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
