// Legacy managers/CoverManager.js `saveEmbeddedCoverArt` and `saveEbookCoverArt`.
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import { extname, join } from 'node:path'
import type { AudioFileObject } from '../db/json-types'
import { pathExists } from '../lib/legacy-utils'
import { logger } from '../lib/logger'
import type { ScanContext } from './context'
import { debug } from './item-updates'
import type { LibraryItemScanData } from './library-item-scan-data'
import { extractCoverImage, type EbookScanData } from './parsers/ebook'
import type { ScanLog } from './scan-log'

/**
 * `extract` writes to a temporary name (a dot file, which scans and the watcher ignore) that is then renamed, so a full disk never leaves
 * a cut-off cover. Null when it fails, and when the cover exists: it is not replaced.
 */
async function saveCover(sc: ScanContext, libraryItemId: string, libraryItemPath: string | null, filename: string, extract: (outputPath: string) => Promise<unknown>): Promise<string | null> {
  const { config, settings, deps } = sc.ctx
  const dir = settings.serverSettings.storeCoverWithItem && libraryItemPath ? libraryItemPath : join(config.metadataPath, 'items', libraryItemId)
  await mkdir(dir, { recursive: true })
  const coverPath = join(dir, filename)
  const coverExists = async () => {
    const exists = await pathExists(coverPath)
    if (exists) logger.warn(`[CoverManager] Extract embedded cover art but cover already exists for "${coverPath}" - bail`)
    return exists
  }
  if (await coverExists()) return null
  const tempPath = join(dir, `.${crypto.randomUUID()}${extname(filename)}`)
  try {
    // A cover path that is no file of the epub counts as extracted: there is nothing then, or a folder.
    if (!(await extract(tempPath)) || !(await stat(tempPath).catch(() => null))?.isFile()) return null
    if (await coverExists()) return null // one may have been uploaded meanwhile
    await rename(tempPath, coverPath)
  } finally {
    await rm(tempPath, { recursive: true, force: true }).catch(() => {})
  }
  try {
    await deps().areas.items.cache.purgeCoverCache(libraryItemId)
  } catch (error) {
    // Without the cache folder there is nothing to purge. After any other error the caller has no path, and the next scan would not replace the cover.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      await rm(coverPath, { force: true }).catch(() => {})
      throw error
    }
  }
  return coverPath
}

/** The cover inside the first audio file that has one. `libraryItemPath` is null for an item that is a single file. */
export async function saveEmbeddedCoverArt(sc: ScanContext, audioFiles: AudioFileObject[], libraryItemId: string, libraryItemPath: string | null): Promise<string | null> {
  const audioFile = audioFiles.find((af) => af.embeddedCoverArt)
  if (!audioFile) return null
  const filename = audioFile.embeddedCoverArt === 'png' ? 'cover.png' : 'cover.jpg'
  return saveCover(sc, libraryItemId, libraryItemPath, filename, (outputPath) => sc.ctx.deps().media.extractCoverArt(audioFile.metadata.path, outputPath))
}

export async function saveEbookCoverArt(sc: ScanContext, ebookScanData: EbookScanData | null, libraryItemId: string, libraryItemPath: string | null): Promise<string | null> {
  if (!ebookScanData?.ebookCoverPath) return null
  const ext = extname(ebookScanData.ebookCoverPath) || '.jpg'
  return saveCover(sc, libraryItemId, libraryItemPath, `cover${ext === '.jpeg' ? '.jpg' : ext}`, (outputPath) => extractCoverImage(ebookScanData, outputPath, sc.ctx.config.metadataPath))
}

/** Follows the cover image of `media` that was removed or renamed, and picks one when there is none: one named "cover", else the first. */
export async function updateCoverFromImages(type: 'book' | 'podcast', media: { title: string | null; coverPath: string | null }, data: LibraryItemScanData, set: (coverPath: string | null) => void, log: ScanLog): Promise<void> {
  let { coverPath } = media
  const update = (path: string | null) => {
    coverPath = path
    set(path)
  }
  // As legacy, only for a book the file itself is looked at too.
  if (coverPath && data.imageLibraryFilesRemoved.some((file) => file.metadata.path === coverPath) && !(type === 'book' && (await pathExists(coverPath)))) update(null)

  const renamed = coverPath && data.imageLibraryFilesModified.find((file) => file.old.metadata.path === coverPath)?.new.metadata.path
  if (renamed && renamed !== coverPath) {
    debug(log, `Updating ${type} cover "${coverPath}" => "${renamed}" for ${type} "${media.title}"`)
    update(renamed)
  }

  const cover = pickCoverImage(data)
  if (!coverPath && cover) update(cover)
}

export function pickCoverImage(data: LibraryItemScanData): string | null {
  const images = data.imageLibraryFiles.map((file) => file.metadata.path)
  return images.find((path) => /\/cover\.[^./]*$/.test(path)) ?? images[0] ?? null
}
