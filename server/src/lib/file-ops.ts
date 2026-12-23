// Legacy utils/fileUtils.js `isWritable` (:468-478) and `copyToExisting` (:556-589).
import { createReadStream, createWriteStream } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { logger } from './logger'

/** Writes and removes `<directory>/accessTest`; legacy's way because `fs.access(W_OK)` fails on Windows. */
export async function isWritable(directory: string): Promise<boolean> {
  try {
    const accessTestFile = join(directory, 'accessTest')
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
