import types from './mime-types.json'

// `mime@1.6.0` (what legacy's `send` uses): the extension table is the package's own merged `types` map, copied
// verbatim into mime-types.json (MIT licence, https://github.com/broofa/mime). Legacy's `utils/constants.js` AudioMimeType
// is layered on top for audio, because mime 1.x has no `m4b`.
export const AUDIO_MIME_TYPES: Record<string, string> = {
  MP3: 'audio/mpeg',
  M4B: 'audio/mp4',
  M4A: 'audio/mp4',
  MP4: 'audio/mp4',
  OGG: 'audio/ogg',
  OGA: 'audio/ogg',
  OPUS: 'audio/ogg',
  AAC: 'audio/aac',
  FLAC: 'audio/flac',
  WMA: 'audio/x-ms-wma',
  AIFF: 'audio/x-aiff',
  AIF: 'audio/x-aiff',
  WEBM: 'audio/webm',
  WEBMA: 'audio/webm',
  MKA: 'audio/x-matroska',
  AWB: 'audio/amr-wb',
  CAF: 'audio/x-caf',
  MPEG: 'audio/mpeg',
  MPG: 'audio/mpeg'
}

/** Legacy `fileUtils.getAudioMimeTypeFromExtname`: `ext` includes the dot (`path.extname`); null when unknown. */
export function getAudioMimeTypeFromExtname(ext: string | null | undefined): string | null {
  if (!ext?.length) return null
  const format = ext.slice(1).toUpperCase()
  return Object.hasOwn(AUDIO_MIME_TYPES, format) ? AUDIO_MIME_TYPES[format]! : null
}

const TYPES = types as Record<string, string>

/**
 * The `Content-Type` Express's `send` sets for a file: `mime.lookup(path)` (default `application/octet-stream`) plus
 * `; charset=UTF-8` for `text/*`, `application/json` and `application/javascript`. Audio callers check
 * `getAudioMimeTypeFromExtname` first, as legacy does (mime 1.x answers `application/octet-stream` for `.m4b`).
 */
export function mimeTypeOf(path: string): string {
  const ext = path.replace(/^.*[./\\]/, '').toLowerCase()
  const type = (Object.hasOwn(TYPES, ext) ? TYPES[ext] : undefined) || 'application/octet-stream'
  return /^text\/|^application\/(javascript|json)/.test(type) ? `${type}; charset=UTF-8` : type
}
