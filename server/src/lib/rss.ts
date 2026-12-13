// TypeScript port of legacy `libs/rss` (node-rss) and the part of `libs/xml` (node-xml) it uses: one string, no indent, no stream.
// Only the options legacy `Feed.buildXml` passes are ported. The output must stay byte-identical to legacy's.
import path from 'node:path'
import { LEGACY_MIME_TYPES } from './legacy-mime-types'

/** Legacy `mime-types` `lookup`: the type of the path's extension, `false` when there is none or it is unknown. */
export function mimeLookup(filePath: string): string | false {
  const extension = path.extname('x.' + filePath).toLowerCase().slice(1)
  return (extension && Object.hasOwn(LEGACY_MIME_TYPES, extension) && LEGACY_MIME_TYPES[extension]) || false
}

/** A node-xml element: `{ name: value }`, where value is a scalar, `{ _attr, _cdata }` or an array of child elements / scalars. */
export type XmlElement = Record<string, unknown>

/** node-xml `escapeForXML`: a non-string (number, boolean, undefined) comes back as is. */
function escapeForXML(value: unknown): unknown {
  return typeof value === 'string' ? value.replace(/[&"<>']/g, (ch) => ({ '&': '&amp;', '"': '&quot;', "'": '&apos;', '<': '&lt;', '>': '&gt;' })[ch]!) : value
}

const attribute = (key: string, value: unknown) => `${key}="${escapeForXML(value)}"`

interface Resolved {
  name: string
  attributes: string[]
  content: Array<Resolved | unknown>
}

/** node-xml `resolve` (no indent). */
function resolve(data: XmlElement): Resolved {
  const name = Object.keys(data)[0]!
  const values = data[name] as any
  const attributes: string[] = []
  const content: Array<Resolved | unknown> = []
  const addAttributes = (obj: Record<string, unknown>) => Object.keys(obj).forEach((key) => attributes.push(attribute(key, obj[key])))

  if (typeof values === 'object') {
    if (values !== null) {
      if (values._attr) addAttributes(values._attr)
      if (values._cdata) content.push(`<![CDATA[${values._cdata}`.replace(/\]\]>/g, ']]]]><![CDATA[>') + ']]>')
      if (Array.isArray(values)) {
        let isStringContent = false
        content.push('')
        for (const value of values) {
          if (typeof value === 'object') {
            if (Object.keys(value)[0] === '_attr') addAttributes(value._attr)
            else content.push(resolve(value))
          } else {
            content.pop()
            isStringContent = true
            content.push(escapeForXML(value))
          }
        }
        if (!isStringContent) content.push('')
      }
    }
  } else {
    content.push(escapeForXML(values))
  }
  return { name, attributes, content }
}

/** node-xml `format` (no indent, no interrupt): a scalar is written as JavaScript stringifies it. */
function format(elem: Resolved | unknown): string {
  if (typeof elem !== 'object' || elem === null) return String(elem)
  const { name, attributes, content } = elem as Resolved
  let out = `<${name}${attributes.length ? ' ' + attributes.join(' ') : ''}${content.length ? '>' : '/>'}`
  if (!content.length) return out
  for (const value of content) if (value !== undefined) out += format(value)
  return `${out}</${name}>`
}

export interface RssItem {
  title?: string | null
  description?: string | null
  url?: string
  guid?: string
  author?: string | null
  date?: string | null
  enclosure?: { url: string; type?: string | null; size?: number | null }
  custom_elements?: XmlElement[]
}

export interface RssOptions {
  title?: string | null
  description?: string
  generator?: string
  feed_url?: string
  site_url?: string
  image_url?: string
  custom_namespaces?: Record<string, string>
  custom_elements?: XmlElement[]
}

/**
 * Legacy `new RSS(options)`, `.item(...)` for each item, then `.xml()`. `now` is the `lastBuildDate` legacy takes from `new Date()`.
 */
export function buildRssXml(options: RssOptions, items: RssItem[], now: Date): string {
  const title = options.title || 'Untitled RSS Feed'
  const description = options.description || ''
  const channel: XmlElement[] = []
  channel.push({ title: { _cdata: title } })
  channel.push({ description: { _cdata: description || title } })
  channel.push({ link: options.site_url || 'https://github.com/advplyr/audiobookshelf' })
  if (options.image_url) channel.push({ image: [{ url: options.image_url }, { title }, { link: options.site_url }] })
  channel.push({ generator: options.generator || 'RSS for Node' })
  channel.push({ lastBuildDate: now.toUTCString() })
  if (options.feed_url) channel.push({ 'atom:link': { _attr: { href: options.feed_url, rel: 'self', type: 'application/rss+xml' } } })
  for (const element of options.custom_elements ?? []) if (element) channel.push(element)

  for (const raw of items) {
    const item = { ...raw, title: raw.title || 'No title', description: raw.description || '', custom_elements: raw.custom_elements || [] }
    const itemValues: XmlElement[] = [{ title: { _cdata: item.title } }]
    if (item.description) itemValues.push({ description: { _cdata: item.description } })
    if (item.url) itemValues.push({ link: item.url })
    if (item.guid || item.title) itemValues.push({ guid: [{ _attr: { isPermaLink: !item.guid && !!item.url } }, item.guid || item.url || item.title] })
    if (item.author) itemValues.push({ 'dc:creator': { _cdata: item.author } })
    if (item.date) itemValues.push({ pubDate: new Date(item.date).toUTCString() })
    if (item.enclosure && item.enclosure.url) {
      itemValues.push({ enclosure: { _attr: { url: item.enclosure.url, length: item.enclosure.size || 0, type: item.enclosure.type || mimeLookup(item.enclosure.url) } } })
    }
    for (const element of item.custom_elements) if (element) itemValues.push(element)
    channel.push({ item: itemValues })
  }

  const attr: Record<string, string> = {
    'xmlns:dc': 'http://purl.org/dc/elements/1.1/',
    'xmlns:content': 'http://purl.org/rss/1.0/modules/content/',
    'xmlns:atom': 'http://www.w3.org/2005/Atom',
    version: '2.0'
  }
  for (const [name, uri] of Object.entries(options.custom_namespaces ?? {})) attr[`xmlns:${name}`] = uri
  return '<?xml version="1.0" encoding="UTF-8"?>' + format(resolve({ rss: [{ _attr: attr }, { channel }] }))
}
