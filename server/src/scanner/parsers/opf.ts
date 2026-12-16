// Legacy utils/parsers/parseOpfMetadata.js.
import { parseString } from 'xml2js'
import { logger } from '../../lib/logger'
import { stripAllTags } from '../../lib/sanitize'

// xml2js output: element names to arrays of strings or `{ _: text, $: attributes }` objects.
type XmlNode = Record<string, any>

export interface OpfMetadata {
  title: string | null
  subtitle: string | null
  authors: string[]
  narrators: string[]
  publishedYear: string | null
  publisher: string | null
  isbn: string | null
  asin: string | null
  description: string | null
  genres: string[]
  language: string | null
  series: Array<{ name: string; sequence: string | null }>
  tags: string[]
}

interface Creator {
  value: string
  role: string | null
  fileAs: string | null
}

/**
 * Legacy `utils/index.js` `xmlToJSON`: xml2js with its defaults; a parse error is logged and gives null.
 * shortcut: same as the private one in lib/podcast-feed.ts (lib/** is not an area file in Plan 3), share it when lib/ opens.
 */
function xmlToJSON(xml: string): Promise<XmlNode | null> {
  return new Promise((resolve) => {
    parseString(xml, (err: Error | null, results: XmlNode) => {
      if (err) {
        logger.error(`[xmlToJSON] Error`, err)
        resolve(null)
      } else {
        resolve(results)
      }
    })
  })
}

/**
 * `<dc:creator opf:role="aut" opf:file-as="Orwell, George">George Orwell</dc:creator>`, or with a declared namespace
 * (`xmlns:ns0=... ns0:role=...`), or EPUB 3 `<meta refines="#id" property="role">`. A creator with no attributes or no text is `false`.
 */
function parseCreators(metadata: XmlNode): Array<Creator | false> | null {
  if (!metadata['dc:creator']?.length) return null
  return metadata['dc:creator'].map((c: XmlNode | string) => {
    if (typeof c !== 'object' || !c['$'] || !c['_']) return false
    const namespace =
      Object.keys(c['$'])
        .find((key) => key.startsWith('xmlns:'))
        ?.split(':')[1] || 'opf'
    const creator: Creator = {
      value: c['_'],
      role: c['$'][`${namespace}:role`] || null,
      fileAs: c['$'][`${namespace}:file-as`] || null
    }

    const id = c['$']['id']
    if (id && metadata.meta.refines?.some((r: XmlNode) => r.refines === `#${id}`)) {
      const creatorMeta = metadata.meta.refines.filter((r: XmlNode) => r.refines === `#${id}`)
      if (creatorMeta) {
        creator.role = creatorMeta.find((r: XmlNode) => r.property === 'role')?.value || creator.role || null
        creator.fileAs = creatorMeta.find((r: XmlNode) => r.property === 'file-as')?.value || creator.fileAs || null
      }
    }

    return creator
  })
}

function fetchCreators(creators: Array<Creator | false> | null, role: string): string[] | null {
  if (!creators?.length) return null
  return [...new Set(creators.filter((c): c is Creator => !!c && c.role === role && !!c.value).map((c) => c.value))]
}

/** First value of a tag: `["text"]` or `[{ _: "text", $: {...} }]`. */
function fetchTagString(metadata: XmlNode, tag: string): string | null {
  if (!metadata[tag] || !metadata[tag].length) return null
  let value = metadata[tag][0]
  if (typeof value === 'object') value = value._
  if (typeof value !== 'string') return null
  return value
}

function fetchDate(metadata: XmlNode): string | null {
  const date = fetchTagString(metadata, 'dc:date')
  if (!date) return null
  const dateSplit = date.split('-')
  if (!dateSplit.length || dateSplit[0]!.length !== 4 || isNaN(Number(dateSplit[0]))) return null
  return dateSplit[0]!
}

/** `<dc:identifier opf:scheme="ISBN">9780141187761</dc:identifier>`, or with a declared namespace. */
function fetchIdentifier(metadata: XmlNode, scheme: string): string | null {
  if (!metadata['dc:identifier']?.length) return null
  const identifierObj = metadata['dc:identifier'].find((i: XmlNode) => {
    if (!i['$']) return false
    const namespace =
      Object.keys(i['$'])
        .find((key) => key.startsWith('xmlns:'))
        ?.split(':')[1] || 'opf'
    return i['$'][`${namespace}:scheme`] === scheme
  })
  return identifierObj?.['_'] || null
}

function fetchDescription(metadata: XmlNode): string | null {
  let description = fetchTagString(metadata, 'dc:description')
  if (!description) return null
  // Only plain text allowed; calibre stores < and > as &lt; and &gt;
  description = description.replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  return stripAllTags(description)
}

function fetchGenres(metadata: XmlNode): string[] {
  if (!metadata['dc:subject'] || !metadata['dc:subject'].length) return []
  return [...new Set<string>(metadata['dc:subject'].filter((g: unknown) => g && typeof g === 'string'))]
}

function fetchSeries(metadataMeta: XmlNode[] | undefined): Array<{ name: string; sequence: string | null }> {
  if (!metadataMeta) return []
  const result: Array<{ name: string; sequence: string | null }> = []
  for (let i = 0; i < metadataMeta.length; i++) {
    if (metadataMeta[i]!.$?.name === 'calibre:series' && metadataMeta[i]!.$.content?.trim()) {
      const name = metadataMeta[i]!.$.content.trim()
      let sequence = null
      if (metadataMeta[i + 1]?.$?.name === 'calibre:series_index' && metadataMeta[i + 1]!.$?.content?.trim()) {
        sequence = metadataMeta[i + 1]!.$.content.trim()
      }
      result.push({ name, sequence })
    }
  }

  // One series found with no series_index: use any series_index meta (calibre:series_index not directly underneath calibre:series)
  if (result.length === 1 && !result[0]!.sequence) {
    const seriesIndexMeta = metadataMeta.find((m) => m.$?.name === 'calibre:series_index' && m.$.content?.trim())
    if (seriesIndexMeta) result[0]!.sequence = seriesIndexMeta.$.content.trim()
  }

  // Remove duplicates
  return result.filter((se, idx) => result.findIndex((s) => s.name === se.name) === idx)
}

function fetchNarrators(creators: Array<Creator | false> | null, metadata: XmlNode): string[] | null {
  const narrators = fetchCreators(creators, 'nrt')
  if (narrators?.length) return narrators
  try {
    const narratorsJSON = JSON.parse(fetchTagString(metadata.meta, 'calibre:user_metadata:#narrators')!.replace(/&quot;/g, '"'))
    return narratorsJSON['#value#']
  } catch {
    return null
  }
}

function fetchTags(metadata: XmlNode): string[] {
  if (!metadata['dc:tag'] || !metadata['dc:tag'].length) return []
  return [...new Set<string>(metadata['dc:tag'].filter((tag: unknown) => tag && typeof tag === 'string'))]
}

function stripPrefix(str: string): string {
  if (!str) return ''
  return str.split(':').pop()!
}

/** Legacy `parseOpfMetadataJson`: `<package>` or `<ns0:package>` parsed by xml2js. Mutates `json` (`metadata.meta`), as legacy. */
export function parseOpfMetadataJson(json: XmlNode): OpfMetadata | null {
  const packageKey = Object.keys(json).find((key) => stripPrefix(key) === 'package')
  if (!packageKey) return null
  const prefix = packageKey.split(':').shift()
  let metadata = prefix ? json[packageKey][`${prefix}:metadata`] || json[packageKey].metadata : json[packageKey].metadata
  if (!metadata) return null
  if (Array.isArray(metadata)) {
    if (!metadata.length) return null
    metadata = metadata[0]
  }

  const metadataMeta: XmlNode[] | undefined = prefix ? metadata[`${prefix}:meta`] || metadata.meta : metadata.meta

  metadata.meta = {}
  if (metadataMeta?.length) {
    metadataMeta.forEach((meta) => {
      if (meta?.['$']?.name) {
        metadata.meta[meta['$'].name] = [meta['$'].content || '']
      } else if (meta?.['$']?.refines) {
        // https://www.w3.org/TR/epub-33/#sec-meta-elem
        if (!metadata.meta.refines) metadata.meta.refines = []
        metadata.meta.refines.push({ value: meta._, refines: meta['$'].refines, property: meta['$'].property })
      }
    })
  }
  const creators = parseCreators(metadata)
  const authors = (fetchCreators(creators, 'aut') || []).map((au) => au?.trim()).filter((au) => au)
  const narrators = (fetchNarrators(creators, metadata) || []).map((nrt) => nrt?.trim()).filter((nrt) => nrt)
  return {
    title: fetchTagString(metadata, 'dc:title'),
    subtitle: fetchTagString(metadata, 'dc:subtitle'),
    authors,
    narrators,
    publishedYear: fetchDate(metadata),
    publisher: fetchTagString(metadata, 'dc:publisher'),
    isbn: fetchIdentifier(metadata, 'ISBN'),
    asin: fetchIdentifier(metadata, 'ASIN'),
    description: fetchDescription(metadata),
    genres: fetchGenres(metadata),
    language: fetchTagString(metadata, 'dc:language'),
    series: fetchSeries(metadataMeta),
    tags: fetchTags(metadata)
  }
}

/** Legacy `parseOpfMetadataXML`: null when the XML does not parse (logged) or has no package metadata. */
export async function parseOpfMetadataXML(xml: string): Promise<OpfMetadata | null> {
  const json = await xmlToJSON(xml)
  if (!json) return null
  return parseOpfMetadataJson(json)
}
