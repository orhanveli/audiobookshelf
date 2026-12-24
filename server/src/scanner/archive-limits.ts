// How much the scanner unpacks from an ebook or comic: a file of a few kilobytes can hold gigabytes.
import { logger } from '../lib/logger'
import type StreamZip from '../lib/node-stream-zip.cjs'
import { cutText } from './log-text'

/** container.xml, a package document, ComicInfo.xml. */
export const MAX_DOCUMENT_SIZE = 10 * 1024 * 1024
export const MAX_COVER_SIZE = 50 * 1024 * 1024

/** Throws, with a warning logged, when `size` (what the archive's directory says the entry unpacks to) is over `limit`. */
export function checkUnpackedSize(archivePath: string, entryName: string, size: number, limit: number): void {
  if (size <= limit) return
  logger.warn(`[scanner] Not unpacking "${cutText(entryName)}" from "${archivePath}": ${size} bytes, the limit is ${limit}`)
  throw new Error('Entry too large')
}

/** `checkUnpackedSize` for what `extract(entryName)` writes: without a file of that name, everything in the directory of that name. */
export async function checkZipEntry(zip: InstanceType<typeof StreamZip.async>, zipPath: string, entryName: string, limit: number): Promise<void> {
  const files = Object.entries(await zip.entries())
  const file = files.find(([name, entry]) => name === entryName && !entry.isDirectory)
  const directory = entryName.endsWith('/') ? entryName : `${entryName}/`
  const size = file ? file[1].size : files.reduce((sum, [name, entry]) => (name.startsWith(directory) ? sum + entry.size : sum), 0)
  checkUnpackedSize(zipPath, entryName, size, limit)
}
