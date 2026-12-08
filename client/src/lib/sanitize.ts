// Ports of legacy plugins/init.client.js sanitizeFilename / sanitizeSlug.

/** Legacy measured with Buffer.byteLength(_, 'utf16le'): two bytes per UTF-16 code unit. */
function utf16ByteLength(str: string): number {
  return str.length * 2
}

/** Node `path.posix.extname` for a name without separators (the sanitizer has already removed `/` and `\`). */
function extname(name: string): string {
  let startDot = -1
  let end = -1
  let preDotState = 0
  for (let i = name.length - 1; i >= 0; i--) {
    if (end === -1) end = i + 1
    if (name[i] === '.') {
      if (startDot === -1) startDot = i
      else if (preDotState !== 1) preDotState = 1
    } else if (startDot !== -1) {
      preDotState = -1
    }
  }
  if (startDot === -1 || end === -1 || preDotState === 0 || (preDotState === 1 && startDot === end - 1 && startDot === 1)) return ''
  return name.slice(startDot, end)
}

export function sanitizeFilename(filename: string | null | undefined, colonReplacement = ' - '): string | false {
  if (typeof filename !== 'string') return false

  // Most file systems limit the filename in bytes; legacy uses 255 bytes counted in UTF-16 (abs issue #1261).
  const MAX_FILENAME_BYTES = 255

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
  const extByteLength = utf16ByteLength(ext)
  if (utf16ByteLength(basename) + extByteLength > MAX_FILENAME_BYTES) {
    const maxBytesForBasename = MAX_FILENAME_BYTES - extByteLength
    let totalBytes = 0
    let trimmedBasename = ''
    for (const char of basename) {
      totalBytes += utf16ByteLength(char)
      if (totalBytes > maxBytesForBasename) break
      trimmedBasename += char
    }
    sanitized = trimmedBasename.trim() + ext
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
    .replace('.', '-')
    .replace(/[^a-z0-9 -_]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/\//g, '')
}
