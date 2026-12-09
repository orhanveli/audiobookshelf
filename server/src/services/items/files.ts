import type { EBookFileObject, LibraryFileObject } from '../../db/json-types'
import { AUDIO_MIME_TYPES } from '../../lib/mime'
import UAParser from '../../lib/ua-parser.cjs'
import { getLibraryFileType } from '../../serializers/files'
import { isPodcastMedia, type LibraryItemExpanded } from '../library-items'

/**
 * `LibraryItemController.downloadLibraryFile`'s check (issue #3310): every browser on an iPhone or iPod is WebKit
 * (`ua.device.vendor === 'Apple' && ua.device.type === 'mobile' && ua.engine.name === 'WebKit'`). An iPad is a tablet.
 */
export function isAppleMobileBrowser(userAgent: string | undefined): boolean {
  const { device, engine } = UAParser(userAgent)
  return device.vendor === 'Apple' && device.type === 'mobile' && engine.name === 'WebKit'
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
