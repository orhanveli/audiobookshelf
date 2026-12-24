// Legacy utils/scandir.js: groups files into library items and reads metadata from folder names.
import { extname, posix } from 'node:path'
import type { LibraryFileObject } from '../db/json-types'
import { getLibraryFileType } from '../serializers/files'
import { libraryFileFromPath } from './file-objects'
import type { FilePathItem } from './file-utils'
import { parse as parseNameString } from './parsers/name-string'

/** Legacy `LibraryItemFilenameMetadata`: only `title` for a podcast, every key for a book. */
export type FilenameMetadata = {
  title: string
  subtitle?: string | null
  asin?: string | null
  authors?: string[]
  narrators?: string[]
  seriesName?: string | null
  seriesSequence?: string | null
  publishedYear?: string | null
}

export function isMediaFile(mediaType: 'book' | 'podcast', ext: string, audiobooksOnly: boolean): boolean {
  const type = getLibraryFileType(ext)
  return type === 'audio' || (type === 'ebook' && mediaType !== 'podcast' && !audiobooksOnly)
}

const isScannableNonMediaFile = (ext: string): boolean => ['text', 'metadata', 'image'].includes(getLibraryFileType(ext))

export const checkFilepathIsAudioFile = (path: string): boolean => getLibraryFileType(extname(path)) === 'audio'

/**
 * Files by library item folder: `{ 'Author/Book': ['CD1/1.mp3', 'cover.jpg'] }`. A media file in the root is an item of its own, with its
 * name in place of the list (typed as legacy's JSDoc has it). `includeNonMediaFiles` lets a cover or metadata file make a group (watcher).
 * A folder's list wins over a root file of the same name (a watcher batch can hold both).
 * The result has no prototype, so a folder named `constructor` is only a key; a `{ ...copy }` has one again.
 */
export function groupFileItemsIntoLibraryItemDirs(mediaType: 'book' | 'podcast', fileItems: FilePathItem[], audiobooksOnly: boolean, includeNonMediaFiles = false): Record<string, string[]> {
  const mediaFileItems: FilePathItem[] = []
  const otherFileItems: FilePathItem[] = []
  for (const item of fileItems) {
    const isMedia = isMediaFile(mediaType, item.extension, audiobooksOnly)
    // In the root only book media files count.
    if (item.deep <= 0 && !(mediaType === 'book' && isMedia)) continue
    if (isMedia || (includeNonMediaFiles && isScannableNonMediaFile(item.extension))) mediaFileItems.push(item)
    else otherFileItems.push(item)
  }

  const groups: Record<string, string[]> = Object.create(null)
  for (const item of mediaFileItems) {
    const dirparts = item.reldirpath.split('/').filter(Boolean)
    if (!dirparts.length) {
      groups[item.name] ??= item.name as unknown as string[]
      continue
    }
    let path = ''
    while (dirparts.length) {
      path = posix.join(path, dirparts.shift()!)
      const group = groups[path]
      if (Array.isArray(group)) {
        group.push(posix.join(dirparts.join('/'), item.name))
        break
      }
      if (!dirparts.length) {
        groups[path] = [item.name]
        break
      }
      // The next directory is the last one and a CD directory: its parent is the item.
      if (dirparts.length === 1 && /^(cd|dis[ck])\s*\d{1,3}$/i.test(dirparts[0]!)) {
        groups[path] = [posix.join(dirparts[0]!, item.name)]
        break
      }
    }
  }

  // The other files join the group of the first directory on their path that has one.
  for (const item of otherFileItems) {
    const dirparts = item.reldirpath.split('/')
    let path = ''
    while (dirparts.length) {
      path = posix.join(path, dirparts.shift()!)
      const group = groups[path]
      if (Array.isArray(group)) {
        group.push(posix.join(dirparts.join('/'), item.name))
        break
      }
    }
  }
  return groups
}

export function buildLibraryFile(libraryItemPath: string, files: string[]): Promise<LibraryFileObject[]> {
  return Promise.all(files.map((file) => libraryFileFromPath(posix.join(libraryItemPath, file), file)))
}

/** `parseSubtitle` is the server setting `scannerParseSubtitle`, which legacy reads from its global. */
export function getDataFromMediaDir(mediaType: 'book' | 'podcast', folderPath: string, relPath: string, parseSubtitle: boolean): { mediaMetadata: FilenameMetadata; relPath: string; path: string } {
  return {
    mediaMetadata: mediaType === 'podcast' ? { title: relPath.split('/').pop()! } : getBookDataFromDir(relPath, parseSubtitle),
    relPath,
    path: posix.join(folderPath, relPath)
  }
}

/** Reads /author/series/title/: the last folder is the title, one before it the author, and with two or more the nearest is the series. */
function getBookDataFromDir(relPath: string, parseSubtitle: boolean): FilenameMetadata {
  const splitDir = relPath.split('/')
  const titleFolder = splitDir.pop()!
  const series = splitDir.length > 1 ? splitDir.pop()! : null
  const author = splitDir.length > 0 ? splitDir.pop()! : null

  // Each step takes one piece of metadata out of the folder name and passes the rest on.
  const [afterAsin, asin] = getASIN(titleFolder)
  const [afterNarrators, narrators] = getNarrator(afterAsin)
  const [afterSequence, sequence] = series ? getSequence(afterNarrators) : [afterNarrators, null]
  const [afterYear, publishedYear] = getPublishedYear(afterSequence)
  const [title, subtitle] = parseSubtitle ? getSubtitle(afterYear) : [afterYear, null]

  return {
    title,
    subtitle,
    asin,
    authors: parseNameString(author)?.names || [],
    narrators: parseNameString(narrators)?.names || [],
    seriesName: series,
    seriesSequence: sequence,
    publishedYear
  }
}

type Extracted = [rest: string, value: string | null]

/** 'Title {Narrator One, Narrator Two}' */
function getNarrator(folder: string): Extracted {
  const match = folder.match(/^(?<title>.*) \{(?<narrators>.*)\}$/)
  return match ? [match.groups!.title!, match.groups!.narrators!] : [folder, null]
}

/** 'Book 2 - Title', 'Title - Subtitle - Vol 12', 'Vol. 3 Title Here', '1980 - Book 2 - Title', '100 - Title', '6. Title', '0.5 - Title' */
function getSequence(folder: string): Extracted {
  // Also matches a title that starts with a 1 to 3 digit number; excluded below.
  const pattern = /^(?<volumeLabel>vol\.? |volume |book )?(?<sequence>\d{0,3}(?:\.\d{1,2})?)(?<trailingDot>\.?)(?: (?<suffix>.*))?$/i
  const parts = folder.split(' - ')
  for (const [i, part] of parts.entries()) {
    const groups = part.match(pattern)?.groups
    // This excludes '101 Dalmations' but includes '101. Dalmations'
    if (!groups || (groups.suffix && !(groups.volumeLabel || groups.trailingDot))) continue
    if (groups.suffix) parts[i] = groups.suffix
    else parts.splice(i, 1)
    // `sequence` is digits, or '' (Number('') is 0, as legacy)
    return [parts.join(' - '), Number(groups.sequence).toString()]
  }
  return [folder, null]
}

/** '1999 - Title' or '(1999) - Title' */
function getPublishedYear(folder: string): Extracted {
  const match = folder.match(/^ *\(?([0-9]{4})\)? * - *(.+)/)
  return match ? [match[2]!, match[1]!] : [folder, null]
}

/** Everything after the first ' - '; '' without one. */
function getSubtitle(folder: string): Extracted {
  const [title, ...subtitle] = folder.split(' - ')
  return [title!, subtitle.join(' - ')]
}

/** 'Title [B0015T963C]' */
function getASIN(folder: string): Extracted {
  const match = folder.match(/(?: |^)\[([A-Z0-9]{10})](?= |$)/)
  return match ? [folder.replace(match[0], '').trim(), match[1]!] : [folder.trim(), null]
}
