// Legacy utils/parsers/parseEbookMetadata.js.
import type { EBookFileObject } from '../../db/json-types'
import { extractComicCoverImage, parseComicMetadata } from './comic'
import type { ComicInfoMetadata } from './comic-info'
import { extractEpubCoverImage, parseEpubMetadata } from './epub'
import type { OpfMetadata } from './opf'

/** Legacy `EBookFileScanData`. */
export interface EbookScanData {
  path: string
  ebookFormat: string
  metadata: OpfMetadata | ComicInfoMetadata | null
  /** Path of the cover image inside the ebook. */
  ebookCoverPath?: string
}

/** Null for a format with no parser and for an ebook that cannot be read (logged). `metadataPath`: a cbr is extracted through `<metadataPath>/tmp`. */
export async function parse(ebookFile: EBookFileObject | null, metadataPath: string): Promise<EbookScanData | null> {
  if (!ebookFile) return null
  if (ebookFile.ebookFormat === 'epub') return parseEpubMetadata(ebookFile)
  if (['cbz', 'cbr'].includes(ebookFile.ebookFormat)) return parseComicMetadata(ebookFile, metadataPath)
  return null
}

/** Writes the ebook's cover to `outputCoverPath`; false when it has none or it cannot be extracted (logged). */
export async function extractCoverImage(scanData: EbookScanData | null, outputCoverPath: string, metadataPath: string): Promise<boolean> {
  if (!scanData?.ebookCoverPath) return false
  if (scanData.ebookFormat === 'epub') return extractEpubCoverImage(scanData.path, scanData.ebookCoverPath, outputCoverPath)
  if (['cbz', 'cbr'].includes(scanData.ebookFormat)) return extractComicCoverImage(scanData.path, scanData.ebookCoverPath, outputCoverPath, metadataPath)
  return false
}
