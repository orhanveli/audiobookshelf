// Legacy utils/comicBookExtractors.js. The libarchive cbz extractor is not ported: legacy never creates it.
import { lstat, mkdir, readdir, readFile, rename, rm } from 'node:fs/promises'
import { dirname, extname, isAbsolute, join, normalize, sep } from 'node:path'
import { createExtractorFromFile, type Extractor } from 'node-unrar-js'
import { copyFileOver, isWritable } from '../lib/file-ops'
import { logger } from '../lib/logger'
import StreamZip from '../lib/node-stream-zip.cjs'
import { sanitizePath } from '../lib/sanitize-path'
import { checkUnpackedSize, checkZipEntry, MAX_COVER_SIZE, MAX_DOCUMENT_SIZE } from './archive-limits'

export interface ComicBookExtractor {
  open(): Promise<void>
  /** Files only, in archive order. */
  getFilePaths(): Promise<string[]>
  /** A text document: throws when it is over `MAX_DOCUMENT_SIZE`. */
  extractToBuffer(file: string): Promise<Uint8Array>
  /** A cover: fails when it is over `MAX_COVER_SIZE`. */
  extractToFile(file: string, outputFilePath: string): Promise<boolean>
  close(): void
}

/** A path from an archive, made relative; throws when it still points outside the directory it is joined to. */
function sanitizeArchivePath(filename: string): string {
  const sanitizedPath = normalize(sanitizePath(filename))
  if (!sanitizedPath || sanitizedPath === '.' || sanitizedPath === '..' || sanitizedPath.startsWith(`..${sep}`) || isAbsolute(sanitizedPath)) {
    throw new Error(`[CbrComicBookExtractor] Unsafe archive path "${filename}"`)
  }
  return sanitizedPath
}

/** fs-extra `move` of a file with `overwrite`. `dest` is only removed once `src` is known to exist and `dest` not to be a directory. */
async function moveFile(src: string, dest: string): Promise<void> {
  await lstat(src)
  const destStat = await lstat(dest).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (destStat?.isDirectory()) throw new Error(`Cannot overwrite directory '${dest}' with non-directory '${src}'.`)
  await mkdir(dirname(dest), { recursive: true })
  await rm(dest, { force: true })
  try {
    await rename(src, dest)
  } catch (error) {
    // Another mount than the temp dir (EPERM: some filesystems answer that instead).
    if (!['EXDEV', 'EPERM'].includes((error as NodeJS.ErrnoException).code!)) throw error
    await copyFileOver(src, dest)
    await rm(src)
  }
}

/** node-unrar-js only extracts to disk: every read goes through `tmpDir`, which is cleaned after each file. */
class CbrComicBookExtractor implements ComicBookExtractor {
  private archive!: Extractor

  constructor(
    private readonly comicPath: string,
    private readonly tmpDir: string
  ) {}

  async open(): Promise<void> {
    await mkdir(this.tmpDir, { recursive: true })
    if (!(await isWritable(this.tmpDir))) throw new Error(`[CbrComicBookExtractor] Temp directory "${this.tmpDir}" is not writable`)
    this.archive = await createExtractorFromFile({ filepath: this.comicPath, targetPath: this.tmpDir, filenameTransform: sanitizeArchivePath })
    logger.debug(`[CbrComicBookExtractor] Opened comic book "${this.comicPath}". Using temp directory "${this.tmpDir}" for extraction.`)
  }

  async getFilePaths(): Promise<string[]> {
    const fileHeaders = [...this.archive.getFileList().fileHeaders]
    const filePaths = fileHeaders.filter((fh) => !fh.flags.directory).map((fh) => fh.name)
    logger.debug(`[CbrComicBookExtractor] Found ${filePaths.length} files in comic book "${this.comicPath}"`)
    return filePaths
  }

  /** Extracts one file into the temp dir; answers its path relative to it. */
  private extractToTmp(file: string, maxSize: number): string {
    const fileHeaders = [...this.archive.getFileList().fileHeaders]
    for (const fh of fileHeaders) if (fh.name === file) checkUnpackedSize(this.comicPath, file, fh.unpSize, maxSize)
    const files = [...this.archive.extract({ files: [file] }).files]
    return sanitizeArchivePath(files[0]!.fileHeader.name)
  }

  private async removeEmptyParentDirs(file: string): Promise<void> {
    for (let dir = dirname(file); dir !== '.'; dir = dirname(dir)) {
      const fullDirPath = join(this.tmpDir, dir)
      if ((await readdir(fullDirPath)).length > 0) break
      await rm(fullDirPath, { recursive: true, force: true })
    }
  }

  async extractToBuffer(file: string): Promise<Uint8Array> {
    const relativePath = this.extractToTmp(file, MAX_DOCUMENT_SIZE)
    const filePath = join(this.tmpDir, relativePath)
    const fileData = await readFile(filePath)
    await rm(filePath, { recursive: true, force: true })
    await this.removeEmptyParentDirs(relativePath)
    logger.debug(`[CbrComicBookExtractor] Extracted file "${file}" from comic book "${this.comicPath}" to buffer, size: ${fileData.length}`)
    return fileData
  }

  async extractToFile(file: string, outputFilePath: string): Promise<boolean> {
    const relativePath = this.extractToTmp(file, MAX_COVER_SIZE)
    await moveFile(join(this.tmpDir, relativePath), outputFilePath)
    await this.removeEmptyParentDirs(relativePath)
    logger.debug(`[CbrComicBookExtractor] Extracted file "${file}" from comic book "${this.comicPath}" to "${outputFilePath}"`)
    return true
  }

  close(): void {
    logger.debug(`[CbrComicBookExtractor] Closed comic book "${this.comicPath}"`)
  }
}

class CbzStreamZipComicBookExtractor implements ComicBookExtractor {
  private archive!: InstanceType<typeof StreamZip.async>

  constructor(private readonly comicPath: string) {}

  async open(): Promise<void> {
    this.archive = new StreamZip.async({ file: this.comicPath })
    logger.debug(`[CbzStreamZipComicBookExtractor] Opened comic book "${this.comicPath}"`)
  }

  async getFilePaths(): Promise<string[]> {
    const entries = await this.archive.entries()
    const fileNames = Object.keys(entries).filter((entry) => !entries[entry]!.isDirectory)
    logger.debug(`[CbzStreamZipComicBookExtractor] Found ${fileNames.length} files in comic book "${this.comicPath}"`)
    return fileNames
  }

  async extractToBuffer(file: string): Promise<Uint8Array> {
    await checkZipEntry(this.archive, this.comicPath, file, MAX_DOCUMENT_SIZE)
    const extracted = await this.archive.entryData(file)
    logger.debug(`[CbzStreamZipComicBookExtractor] Extracted file "${file}" from comic book "${this.comicPath}" to buffer, size: ${extracted.length}`)
    return extracted
  }

  async extractToFile(file: string, outputFilePath: string): Promise<boolean> {
    try {
      await checkZipEntry(this.archive, this.comicPath, file, MAX_COVER_SIZE)
      await this.archive.extract(file, outputFilePath)
      logger.debug(`[CbzStreamZipComicBookExtractor] Extracted file "${file}" from comic book "${this.comicPath}" to "${outputFilePath}"`)
      return true
    } catch (error) {
      logger.error(`[CbzStreamZipComicBookExtractor] Failed to extract file "${file}" to "${outputFilePath}"`, error)
      return false
    }
  }

  close(): void {
    this.archive
      .close()
      .then(() => logger.debug(`[CbzStreamZipComicBookExtractor] Closed comic book "${this.comicPath}"`))
      .catch((error) => logger.error(`[CbzStreamZipComicBookExtractor] Failed to close comic book "${this.comicPath}"`, error))
  }
}

/** By file extension; throws for anything but `.cbr` and `.cbz`. A cbr is extracted through `<metadataPath>/tmp`. */
export function createComicBookExtractor(comicPath: string, metadataPath: string): ComicBookExtractor {
  const ext = extname(comicPath).toLowerCase()
  if (ext === '.cbr') return new CbrComicBookExtractor(comicPath, join(metadataPath, 'tmp'))
  if (ext === '.cbz') return new CbzStreamZipComicBookExtractor(comicPath)
  throw new Error(`Unsupported comic book format "${ext}"`)
}
