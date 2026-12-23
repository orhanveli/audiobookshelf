import type { AudioFileObject, ChapterObject, EBookFileObject, FileMetadataJson, LibraryFileObject } from '../db/json-types'
import { SUPPORTED_IMAGE_TYPES } from '../lib/file-types'
import { AUDIO_MIME_TYPES } from '../lib/mime'

// Legacy `objects/files/*.js` toJSON methods. Key order is part of the contract with clients and the parity suite.
// Output of `toOldJSON*` copies the stored `audioFiles` / `ebookFile` / `chapters` as they are (`structuredClone`), as legacy does;
// these functions are for the places where legacy goes through the class (`libraryFiles`, scanner results, tracks).

// Legacy `utils/globals.js`.
const AUDIO_TYPES = ['m4b', 'mp3', 'm4a', 'flac', 'opus', 'ogg', 'oga', 'mp4', 'aac', 'wma', 'aiff', 'aif', 'wav', 'webm', 'webma', 'mka', 'awb', 'caf', 'mpg', 'mpeg']
const EBOOK_TYPES = ['epub', 'pdf', 'mobi', 'azw3', 'cbr', 'cbz']
const TEXT_TYPES = ['txt', 'nfo']
const METADATA_TYPES = ['opf', 'abs', 'xml', 'json']

/** Legacy `FileMetadata.format`: the extension without its dot, lowercase. */
const formatOf = (metadata: Pick<FileMetadataJson, 'ext'> | null | undefined): string => (metadata?.ext ? metadata.ext.slice(1).toLowerCase() : '')

/** Legacy `FileMetadata.toJSON`. */
export function fileMetadataToJSON(metadata: FileMetadataJson | null | undefined): FileMetadataJson {
  // `new FileMetadata(null)` leaves every key null, which survives in JSON.
  if (!metadata) return { filename: null, ext: null, path: null, relPath: null, size: null, mtimeMs: null, ctimeMs: null, birthtimeMs: null } as unknown as FileMetadataJson
  return { filename: metadata.filename, ext: metadata.ext, path: metadata.path, relPath: metadata.relPath, size: metadata.size, mtimeMs: metadata.mtimeMs, ctimeMs: metadata.ctimeMs, birthtimeMs: metadata.birthtimeMs }
}

export type LibraryFileType = 'image' | 'audio' | 'ebook' | 'text' | 'metadata' | 'unknown'

/** Legacy `LibraryFile.fileType`; `ext` includes the dot. */
export function getLibraryFileType(ext: string): LibraryFileType {
  const format = formatOf({ ext })
  if (SUPPORTED_IMAGE_TYPES.includes(format)) return 'image'
  if (AUDIO_TYPES.includes(format)) return 'audio'
  if (EBOOK_TYPES.includes(format)) return 'ebook'
  if (TEXT_TYPES.includes(format)) return 'text'
  if (METADATA_TYPES.includes(format)) return 'metadata'
  return 'unknown'
}

/** Legacy `new LibraryFile(file).toJSON()`: adds `fileType`, which the column does not keep. */
export function libraryFileToJSON(file: LibraryFileObject) {
  return {
    ino: file.ino,
    metadata: fileMetadataToJSON(file.metadata),
    isSupplementary: file.isSupplementary === undefined ? null : file.isSupplementary,
    addedAt: file.addedAt,
    updatedAt: file.updatedAt,
    fileType: getLibraryFileType(file.metadata?.ext)
  }
}

/** Legacy `AudioFile.mimeType`: by the file's format, `audio/mpeg` when unknown. */
export const audioMimeType = (file: Pick<AudioFileObject, 'metadata'>): string => AUDIO_MIME_TYPES[formatOf(file.metadata).toUpperCase()] ?? AUDIO_MIME_TYPES.MP3!

// Legacy `AudioMetaTags` constructor order: `toJSON` walks the properties in this order, not the stored one. The last two are new (upstream #5250).
const META_TAG_KEYS = ['tagAlbum', 'tagAlbumSort', 'tagArtist', 'tagArtistSort', 'tagGenre', 'tagTitle', 'tagTitleSort', 'tagSeries', 'tagSeriesPart', 'tagGrouping', 'tagTrack', 'tagDisc', 'tagSubtitle', 'tagAlbumArtist', 'tagDate', 'tagComposer', 'tagPublisher', 'tagComment', 'tagDescription', 'tagEncoder', 'tagEncodedBy', 'tagIsbn', 'tagLanguage', 'tagASIN', 'tagItunesId', 'tagPodcastType', 'tagEpisodeType', 'tagOverdriveMediaMarker', 'tagOriginalYear', 'tagReleaseCountry', 'tagReleaseType', 'tagReleaseStatus', 'tagISRC', 'tagMusicBrainzTrackId', 'tagMusicBrainzAlbumId', 'tagMusicBrainzAlbumArtistId', 'tagMusicBrainzArtistId', 'tagItunesAdvisory', 'tagAbridged']

/** Legacy `new AudioMetaTags(tags).toJSON()`: only the known tags that are set. */
const metaTagsToJSON = (tags: AudioFileObject['metaTags'] | null | undefined) => Object.fromEntries(META_TAG_KEYS.filter((key) => tags?.[key]).map((key) => [key, tags![key]]))

/** Legacy `new AudioFile(data).toJSON()` (also accepts the pre-2.x `cdNumFromFilename`). */
export function audioFileToJSON(file: AudioFileObject & { cdNumFromFilename?: number | null }): AudioFileObject {
  return {
    index: file.index,
    ino: file.ino,
    metadata: fileMetadataToJSON(file.metadata || ({} as FileMetadataJson)), // legacy `new FileMetadata(data.metadata || {})`
    addedAt: file.addedAt,
    updatedAt: file.updatedAt,
    trackNumFromMeta: file.trackNumFromMeta,
    discNumFromMeta: file.discNumFromMeta,
    trackNumFromFilename: file.trackNumFromFilename,
    discNumFromFilename: file.cdNumFromFilename !== undefined ? file.cdNumFromFilename : file.discNumFromFilename,
    manuallyVerified: !!file.manuallyVerified,
    exclude: !!file.exclude,
    error: file.error || null,
    format: file.format,
    duration: file.duration,
    bitRate: file.bitRate,
    language: file.language,
    codec: file.codec || null,
    timeBase: file.timeBase,
    channels: file.channels,
    channelLayout: file.channelLayout,
    chapters: file.chapters,
    embeddedCoverArt: file.embeddedCoverArt || null,
    metaTags: metaTagsToJSON(file.metaTags),
    mimeType: audioMimeType(file)
  }
}

export interface AudioTrackJSON {
  index: number
  startOffset: number
  duration: number
  title: string
  contentUrl: string
  mimeType: string
  codec: string | null
  metadata: FileMetadataJson | null
}

/** Legacy `AudioTrack.setData(itemId, audioFile, startOffset)` then `toJSON()`. */
export function audioTrackFromAudioFile(libraryItemId: string, file: AudioFileObject, startOffset: number): AudioTrackJSON {
  return {
    index: file.index,
    startOffset,
    duration: file.duration,
    title: file.metadata.filename || '',
    contentUrl: `/api/items/${libraryItemId}/file/${file.ino}`,
    mimeType: audioMimeType(file),
    codec: file.codec || null,
    metadata: fileMetadataToJSON(file.metadata)
  }
}

/** Legacy `AudioTrack.setFromStream(title, duration, contentUrl)` then `toJSON()`. */
export function audioTrackFromStream(title: string, duration: number, contentUrl: string): AudioTrackJSON {
  return { index: 1, startOffset: 0, duration, title, contentUrl, mimeType: 'application/vnd.apple.mpegurl', codec: null, metadata: null }
}

/** Legacy `new EBookFile(file).toJSON()`. */
export function ebookFileToJSON(file: EBookFileObject): EBookFileObject {
  return {
    ino: file.ino,
    metadata: fileMetadataToJSON(file.metadata),
    ebookFormat: file.ebookFormat || formatOf(file.metadata),
    addedAt: file.addedAt,
    updatedAt: file.updatedAt
  }
}

/** Legacy `Book.getChapters` / `structuredClone(chapters)`: a deep copy, `[]` when the column is empty. */
export const chaptersToJSON = (chapters: ChapterObject[] | null | undefined): ChapterObject[] => structuredClone(chapters) || []
