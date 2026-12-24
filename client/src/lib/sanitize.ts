// Ports of legacy plugins/init.client.js sanitizeFilename / sanitizeSlug.
import { extname } from './path'

const MAX_FILENAME_BYTES = 255
const utf8 = new TextEncoder()
const utf8ByteLength = (name: string) => utf8.encode(name).length
/** Legacy counts UTF-16 bytes; Linux limits the UTF-8 bytes, which are more for e.g. Chinese (upstream #4121). A name must fit both, as on the server (`lib/upload-path.ts`). */
const filenameByteLength = (name: string) => Math.max(name.length * 2, utf8ByteLength(name))

/** `base` + `suffix`, with `base` cut at a whole character so that the name fits. */
function fitFilename(base: string, suffix: string): string {
  if (filenameByteLength(base + suffix) <= MAX_FILENAME_BYTES) return base + suffix
  let trimmed = ''
  for (const char of base) {
    if (filenameByteLength(trimmed + char + suffix) > MAX_FILENAME_BYTES) break
    trimmed += char
  }
  return trimmed.trim() + suffix
}

export function sanitizeFilename(filename: string | null | undefined, colonReplacement = ' - '): string | false {
  if (typeof filename !== 'string') return false

  const replacement = ''
  const illegalRe = /[/?<>\\:*|"]/g
  const controlRe = /[\x00-\x1f\x80-\x9f]/g
  const reservedRe = /^\.+$/
  const windowsReservedRe = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i
  const windowsTrailingRe = /[. ]+$/
  const lineBreaks = /[\n\r]/g

  let sanitized = filename
    .replace(':', colonReplacement) // first colon only
    .replace(illegalRe, replacement)
    .replace(controlRe, replacement)
    .replace(reservedRe, replacement)
    .replace(lineBreaks, replacement)
    .replace(windowsReservedRe, replacement)
    .replace(windowsTrailingRe, replacement)
    .replace(/\s+/g, ' ')

  const ext = extname(sanitized)
  const basename = ext ? sanitized.slice(0, -ext.length) : sanitized
  if (filenameByteLength(sanitized) > MAX_FILENAME_BYTES) {
    // As on the server: when `ext` (all after the last dot of a title such as `Vol. 1 <long>`) leaves no room for `basename`, the whole name is cut.
    const shortest = ([...basename][0] ?? '') + ext
    const legacyAnswersExt = shortest.length * 2 > MAX_FILENAME_BYTES && utf8ByteLength(ext) <= MAX_FILENAME_BYTES
    sanitized = utf8ByteLength(shortest) > MAX_FILENAME_BYTES && !legacyAnswersExt ? fitFilename(sanitized, '') : fitFilename(basename, ext)
  }
  return sanitized
}

/** Source: https://gist.github.com/spyesx/561b1d65d4afb595f295, modified to allow underscores (legacy). */
export function sanitizeSlug(str: string | null | undefined): string {
  if (!str) return ''
  str = str.replace(/^\s+|\s+$/g, '').toLowerCase()

  const from = 'àáäâèéëêìíïîòóöôùúüûñçěščřžýúůďťň·/,:;'
  const to = 'aaaaeeeeiiiioooouuuuncescrzyuudtn-----'
  for (let i = 0, l = from.length; i < l; i++) {
    str = str.replace(new RegExp(from.charAt(i), 'g'), to.charAt(i))
  }

  return str
    .replace(/\./g, '-')
    .replace(/[^a-z0-9 _-]/g, '') // legacy's ` -_` is a range that lets `?`, `#`, `%`, `/` and others through
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
}

/** Elements kept, with the attributes each may keep (any other attribute, `on*` and `style` included, is dropped). */
const HTML_ALLOWED: Record<string, readonly string[]> = {
  a: ['href', 'title'],
  img: ['src', 'alt', 'title'],
  th: ['align'],
  td: ['align'],
  ...Object.fromEntries(['p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'strong', 'b', 'em', 'i', 'del', 's', 'code', 'pre', 'blockquote', 'table', 'thead', 'tbody', 'tr', 'span', 'div', 'sup', 'sub'].map((tag) => [tag, []]))
}
/** Elements removed with everything inside them; any other unknown element is unwrapped (its text stays). */
const HTML_DROPPED = new Set(['script', 'style', 'iframe', 'frame', 'frameset', 'object', 'embed', 'noscript', 'template', 'svg', 'math', 'form', 'input', 'textarea', 'select', 'button', 'link', 'meta', 'base', 'title'])
const URL_ATTRIBUTES = new Set(['href', 'src'])

/** http(s), mailto, or a relative URL; browsers ignore whitespace and control characters inside a scheme, so they are removed first. */
function isSafeUrl(value: string): boolean {
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(value.replace(/[\s\u0000-\u001f\u007f]/g, ''))
  return !scheme || ['http', 'https', 'mailto'].includes(scheme[1].toLowerCase())
}

function cleanChildren(parent: Node): void {
  for (const node of Array.from(parent.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) continue
    if (node.nodeType !== Node.ELEMENT_NODE) {
      node.remove()
      continue
    }
    const el = node as Element
    const tag = el.localName
    if (HTML_DROPPED.has(tag)) {
      el.remove()
      continue
    }
    cleanChildren(el)
    const allowed = HTML_ALLOWED[tag]
    if (!allowed) {
      el.replaceWith(...Array.from(el.childNodes))
      continue
    }
    for (const { name, value } of Array.from(el.attributes)) {
      if (!allowed.includes(name) || (URL_ATTRIBUTES.has(name) && !isSafeUrl(value))) el.removeAttribute(name)
    }
  }
}

/**
 * Allowlist HTML sanitizer for HTML the app injects that does not come from its own server (the changelog's rendered
 * GitHub release notes, P4-R11). Keeps text formatting, headings, lists, links, code, tables and images; drops scripts,
 * styles, frames, forms, event handlers, `style`/`class`/`id` and non-http(s)/mailto URLs. Parsing with `DOMParser` is
 * inert: nothing runs or loads while the input is cleaned.
 */
export function sanitizeHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  cleanChildren(doc.body)
  return doc.body.innerHTML
}

/** Legacy `prompt/Confirm.vue` `escapeHtml`: text made safe to put inside HTML. */
export const escapeHtml = (value: string): string => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
