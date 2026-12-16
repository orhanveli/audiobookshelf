import { basename } from 'node:path'

// content-disposition@0.5.4 `contentDisposition(filename)` as `res.attachment` / `res.download` call it (type `attachment`, fallback on).
const ENCODE_URL_ATTR_CHAR = /[\x00-\x20"'()*,/:;<=>?@[\\\]{}\x7f]/g
const HEX_ESCAPE = /%[0-9A-Fa-f]{2}/
const NON_LATIN1 = /[^\x20-\x7e\xa0-\xff]/g
const TEXT = /^[\x20-\x7e\x80-\xff]+$/

const pencode = (char: string): string => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
const qstring = (value: string): string => `"${value.replace(/([\\"])/g, '\\$1')}"`
const ustring = (value: string): string => `UTF-8''${encodeURIComponent(value).replace(ENCODE_URL_ATTR_CHAR, pencode)}`

/** `attachment; filename="<name>"`, plus `filename*=UTF-8''...` when the base name is not plain Latin-1 text. Header values are Latin-1 on the wire, as in Node. */
export function contentDisposition(filename?: string): string {
  if (filename === undefined) return 'attachment'
  const name = basename(filename)
  const isQuotedString = TEXT.test(name)
  const fallbackName = name.replace(NON_LATIN1, '?')
  const hasFallback = fallbackName !== name
  const params: Record<string, string> = {}
  if (hasFallback || !isQuotedString || HEX_ESCAPE.test(name)) params['filename*'] = ustring(name)
  if (isQuotedString || hasFallback) params.filename = qstring(hasFallback ? fallbackName : name)
  // keys sorted, as the package does: `filename` before `filename*`
  return ['attachment', ...Object.keys(params).sort().map((key) => `${key}=${params[key]}`)].join('; ')
}
