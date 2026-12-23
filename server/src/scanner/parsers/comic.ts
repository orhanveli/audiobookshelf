// Legacy utils/parsers/parseComicMetadata.js.
import { extname } from 'node:path'
import type { EBookFileObject } from '../../db/json-types'
import { logger } from '../../lib/logger'
import { xmlToJSON } from '../../lib/podcast-feed'
import { createComicBookExtractor, type ComicBookExtractor } from '../comic-extractors'
import { parseComicInfoMetadata, type ComicInfoMetadata } from './comic-info'
import type { EbookScanData } from './ebook'

// `globals.SupportedImageTypes` (`utils/globals.js:2`)
const SUPPORTED_IMAGE_TYPES = ['png', 'jpg', 'jpeg', 'webp']

/** Writes one image of the comic to `outputCoverPath`; false (logged) when that fails. */
export async function extractComicCoverImage(comicPath: string, comicImageFilepath: string, outputCoverPath: string, metadataPath: string): Promise<boolean> {
  let archive: ComicBookExtractor | null = null
  try {
    archive = createComicBookExtractor(comicPath, metadataPath)
    await archive.open()
    return await archive.extractToFile(comicImageFilepath, outputCoverPath)
  } catch (error) {
    logger.error(`[parseComicMetadata] Failed to extract image "${comicImageFilepath}" from comicPath "${comicPath}" into "${outputCoverPath}"`, error)
    return false
  } finally {
    archive?.close()
  }
}

/** Metadata of `ComicInfo.xml` (null without one) and the first image in natural order as cover; null (logged) when the comic cannot be read. */
export async function parseComicMetadata(ebookFile: EBookFileObject, metadataPath: string): Promise<EbookScanData | null> {
  const comicPath = ebookFile.metadata.path
  logger.debug(`[parseComicMetadata] Parsing comic metadata at "${comicPath}"`)
  let archive: ComicBookExtractor | null = null
  try {
    archive = createComicBookExtractor(comicPath, metadataPath)
    await archive.open()

    // As legacy: when the list cannot be read, `sort` on undefined throws and the outer catch logs a second line.
    const filePaths = (await archive.getFilePaths().catch((error) => {
      logger.error(`[parseComicMetadata] Failed to get file paths from comic at "${comicPath}"`, error)
    })) as string[]
    filePaths.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }))

    let metadata: ComicInfoMetadata | null = null
    if (filePaths.includes('ComicInfo.xml')) {
      const comicInfoData = await archive.extractToBuffer('ComicInfo.xml')
      metadata = parseComicInfoMetadata(await xmlToJSON(new TextDecoder().decode(comicInfoData)))
    }

    const payload: EbookScanData = { path: comicPath, ebookFormat: ebookFile.ebookFormat, metadata }

    const firstImagePath = filePaths.find((filePath) => SUPPORTED_IMAGE_TYPES.includes(extname(filePath).toLowerCase().slice(1)))
    if (firstImagePath) {
      payload.ebookCoverPath = firstImagePath
    } else {
      logger.warn(`[parseComicMetadata] Cover image not found in comic at "${comicPath}"`)
    }

    return payload
  } catch (error) {
    logger.error(`[parseComicMetadata] Failed to parse comic metadata at "${comicPath}"`, error)
    return null
  } finally {
    archive?.close()
  }
}
