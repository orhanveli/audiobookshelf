import type { EBookFileObject, LibraryFileObject } from '../../db/json-types'
import { AUDIO_MIME_TYPES } from '../../lib/mime'
import { getLibraryFileType } from '../../serializers/files'
import { isPodcastMedia, type LibraryItemExpanded } from '../library-items'

// Legacy's vendored ua-parser-js 0.7.31 (`libs/uaParser`): only the rules that decide `device.vendor === 'Apple' &&
// device.type === 'mobile'` and `engine.name`. The first device rule that matches wins, so the Samsung rules before the iPhone one count.
const DEVICE_RULES_BEFORE_IPHONE = [
  /\b(sch-i[89]0\d|shw-m380s|sm-[pt]\w{2,4}|gt-[pn]\d{2,4}|sgh-t8[56]9|nexus 10)/i,
  /\b((?:s[cgp]h|gt|sm)-\w+|galaxy nexus)/i,
  /samsung[- ]([-\w]+)/i,
  /sec-(sgh\w+)/i
]
const IPHONE_RULE = /\((ip(?:hone|od)[\w ]*);/i
// Engine rules in order; the name is the fixed string or the first capture group (as the user agent spells it).
const ENGINE_RULES: Array<[RegExp, string | null]> = [
  [/windows.+ edge\/([\w\.]+)/i, 'EdgeHTML'],
  [/webkit\/537\.36.+chrome\/(?!27)([\w\.]+)/i, 'Blink'],
  [/(presto)\/([\w\.]+)/i, null],
  [/(webkit|trident|netfront|netsurf|amaya|lynx|w3m|goanna)\/([\w\.]+)/i, null],
  [/ekioh(flow)\/([\w\.]+)/i, null],
  [/(khtml|tasman|links)[\/ ]\(?([\w\.]+)/i, null],
  [/(icab)[\/ ]([23]\.[\d\.]+)/i, null],
  [/rv\:([\w\.]{1,9})\b.+(gecko)/i, 'gecko']
]
const UA_MAX_LENGTH = 255

function engineName(ua: string): string | undefined {
  for (const [rule, name] of ENGINE_RULES) {
    const match = rule.exec(ua)
    // `rv:… gecko` maps [VERSION, NAME]: the name is the second group
    if (match) return name === 'gecko' ? match[2] : (name ?? match[1])
  }
  return undefined
}

/**
 * `LibraryItemController.downloadLibraryFile`'s check (issue #3310): every browser on an iPhone or iPod is WebKit
 * (`ua.device.vendor === 'Apple' && ua.device.type === 'mobile' && ua.engine.name === 'WebKit'`). An iPad is a tablet.
 */
export function isAppleMobileBrowser(userAgent: string | undefined): boolean {
  if (!userAgent) return false
  // ua-parser's `setUA`: a user agent over 255 characters is trimmed, then cut to 255
  const ua = userAgent.length > UA_MAX_LENGTH ? userAgent.replace(/^\s\s*/, '').replace(/\s\s*$/, '').substring(0, UA_MAX_LENGTH) : userAgent
  if (DEVICE_RULES_BEFORE_IPHONE.some((rule) => rule.test(ua)) || !IPHONE_RULE.test(ua)) return false
  return engineName(ua) === 'WebKit'
}

/** The `Content-Type` legacy sets before `res.download` of a library file: its audio type, `audio/m4b` for `audio/mp4` on an Apple mobile browser. */
export function downloadAudioMimeType(audioMimeType: string | null, userAgent: string | undefined): string | null {
  if (audioMimeType && isAppleMobileBrowser(userAgent) && audioMimeType === AUDIO_MIME_TYPES.M4B) return 'audio/m4b'
  return audioMimeType
}

export type EbookLookup = { ok: true; file: EBookFileObject | LibraryFileObject } | { ok: false; status: 400 | 404 }

/**
 * `LibraryItemController.getEBookFile`'s lookup: with a file id, the item's library file (already found by `requireLibraryItem`)
 * must be an ebook (400); without one, the book's primary `ebookFile` (404 when there is none, and always for a podcast).
 */
export function findEbookFile(item: LibraryItemExpanded, libraryFile: LibraryFileObject | undefined, fileId: string | undefined): EbookLookup {
  if (fileId) {
    if (!libraryFile || getLibraryFileType(libraryFile.metadata.ext) !== 'ebook') return { ok: false, status: 400 }
    return { ok: true, file: libraryFile }
  }
  const ebookFile = isPodcastMedia(item.media) ? null : item.media.ebookFile
  return ebookFile ? { ok: true, file: ebookFile } : { ok: false, status: 404 }
}
