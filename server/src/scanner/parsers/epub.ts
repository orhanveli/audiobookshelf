// Legacy utils/parsers/parseEpubMetadata.js.
import { dirname, posix } from 'node:path'
import type { EBookFileObject } from '../../db/json-types'
import { logger } from '../../lib/logger'
import StreamZip from '../../lib/node-stream-zip.cjs'
import { xmlToJSON, type XmlNode } from '../../lib/podcast-feed'
import type { EbookScanData } from './ebook'
import { parseOpfMetadataJson } from './opf'

async function closeZip(zip: InstanceType<typeof StreamZip.async>): Promise<void> {
  await zip.close().catch((error) => logger.error(`[parseEpubMetadata] Failed to close zip`, error))
}

/** One XML file of the epub, parsed; null when it is missing, empty or does not parse (logged). */
async function extractXmlToJson(epubPath: string, xmlFilepath: string): Promise<XmlNode | null> {
  const zip = new StreamZip.async({ file: epubPath })
  const data = await zip.entryData(xmlFilepath).catch((error) => {
    logger.error(`[parseEpubMetadata] Failed to extract ${xmlFilepath} from epub at "${epubPath}"`, error)
  })
  await closeZip(zip)
  const filedata = data?.toString('utf8')
  return filedata ? xmlToJSON(filedata) : null
}

/** Writes one image of the epub to `outputCoverPath`; false (logged) when that fails. */
export async function extractEpubCoverImage(epubPath: string, epubImageFilepath: string, outputCoverPath: string): Promise<boolean> {
  const zip = new StreamZip.async({ file: epubPath })
  const success = await zip.extract(epubImageFilepath, outputCoverPath).then(
    () => true,
    (error) => {
      logger.error(`[parseEpubMetadata] Failed to extract image ${epubImageFilepath} from epub at "${epubPath}"`, error)
      return false
    }
  )
  await closeZip(zip)
  return success
}

/** For the log. A document nested deep enough overflows the stack of `JSON.stringify`. */
function printJson(json: XmlNode): string {
  try {
    return JSON.stringify(json, null, 2)
  } catch {
    return '(nested too deeply to print)'
  }
}

/** The manifest item of the cover: the id in `<meta name="cover" content="id"/>`, else the `cover-image` property, else the first image. */
function findCoverItem(packageJson: XmlNode): XmlNode | undefined {
  let packageMetadata = packageJson.package?.metadata
  if (Array.isArray(packageMetadata)) packageMetadata = packageMetadata[0]
  const metaCoverId = packageMetadata?.meta?.find?.((meta: XmlNode) => meta.$?.name === 'cover')?.$?.content

  const items: XmlNode[] | undefined = packageJson.package?.manifest?.[0]?.item
  return (
    (metaCoverId && items?.find((item) => item.$?.id === metaCoverId)) ||
    items?.find((item) => item.$?.properties?.split(' ')?.includes('cover-image')) ||
    items?.find((item) => item.$?.['media-type']?.startsWith('image/'))
  )
}

/** Metadata of the package document (OPF) and the cover's path inside the epub; null (logged) when the epub cannot be read. */
export async function parseEpubMetadata(ebookFile: EBookFileObject): Promise<EbookScanData | null> {
  const epubPath = ebookFile.metadata.path
  logger.debug(`Parsing metadata from epub at "${epubPath}"`)
  const containerJson = await extractXmlToJson(epubPath, 'META-INF/container.xml')
  if (!containerJson) return null

  const packageDocPath: string | undefined = containerJson.container?.rootfiles?.[0]?.rootfile?.[0]?.$?.['full-path']
  if (!packageDocPath) {
    logger.error(`Failed to get package doc path in Container.xml`, printJson(containerJson))
    return null
  }

  const packageJson = await extractXmlToJson(epubPath, packageDocPath)
  if (!packageJson) return null

  // Before the OPF parser, which rewrites the `metadata.meta` it reads.
  const coverImagePath: string | undefined = findCoverItem(packageJson)?.$?.href
  const opfMetadata = parseOpfMetadataJson(packageJson)
  if (!opfMetadata) {
    logger.error(`Unable to parse metadata in package doc with json`, printJson(packageJson))
    return null
  }

  const payload: EbookScanData = { path: epubPath, ebookFormat: 'epub', metadata: opfMetadata }

  if (coverImagePath) {
    payload.ebookCoverPath = posix.join(dirname(packageDocPath), coverImagePath)
  } else {
    logger.warn(`Cover image not found in manifest for epub at "${epubPath}"`)
  }

  return payload
}
