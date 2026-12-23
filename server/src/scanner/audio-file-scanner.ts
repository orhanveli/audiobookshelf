// Legacy scanner/AudioFileScanner.js: probes audio files, orders them, and reads metadata and chapters from their tags.
import { basename, dirname, extname } from 'node:path'
import type { AudioFileObject, AudioMetaTagsJson, ChapterObject, LibraryFileObject } from '../db/json-types'
import { logger, LogLevel } from '../lib/logger'
import { sanitize } from '../lib/sanitize'
import type { AudioMetaTagKey } from '../media/media-probe-data'
import { probe, rawProbe } from '../media/prober'
import type { ScanContext } from './context'
import { audioFileFromProbe } from './file-objects'
import type { LibraryItemScanData } from './library-item-scan-data'
import { cutText } from './log-text'
import { parse as parseNameString } from './parsers/name-string'
import { parseOverdriveMediaMarkersAsChapters } from './parsers/overdrive-markers'
import { parseSeriesString } from './parsers/series-string'
import type { ScanLog } from './scan-log'
import type { FilenameMetadata } from './scandir'
import type { BookScanMetadata, EpisodeScanFields, PodcastScanMetadata } from './types'

const PROBE_BATCH_SIZE = 32

interface TagMapping<Key> {
  tag: AudioMetaTagKey
  /** Read when `tag` is empty. */
  altTag?: AudioMetaTagKey
  key: Key
}

const BOOK_TAGS: TagMapping<'narrators' | 'description' | 'publisher' | 'publishedYear' | 'subtitle' | 'title' | 'authors' | 'genres' | 'series' | 'isbn' | 'language' | 'asin' | 'explicit' | 'abridged'>[] = [
  { tag: 'tagComposer', key: 'narrators' },
  { tag: 'tagDescription', altTag: 'tagComment', key: 'description' },
  { tag: 'tagPublisher', key: 'publisher' },
  { tag: 'tagDate', key: 'publishedYear' },
  { tag: 'tagSubtitle', key: 'subtitle' },
  { tag: 'tagAlbum', altTag: 'tagTitle', key: 'title' },
  { tag: 'tagArtist', altTag: 'tagAlbumArtist', key: 'authors' },
  { tag: 'tagGenre', key: 'genres' },
  { tag: 'tagSeries', altTag: 'tagGrouping', key: 'series' },
  { tag: 'tagIsbn', key: 'isbn' },
  { tag: 'tagLanguage', key: 'language' },
  { tag: 'tagASIN', key: 'asin' },
  { tag: 'tagItunesAdvisory', key: 'explicit' },
  { tag: 'tagAbridged', key: 'abridged' }
]

/** Any other value says nothing. ITUNESADVISORY: 0 is not rated, 2 is clean, 4 is explicit in older iTunes files. */
const FLAG_VALUES = {
  explicit: new Map([['1', true], ['4', true], ['0', false], ['2', false]]),
  abridged: new Map([['1', true], ['true', true], ['yes', true], ['0', false], ['false', false], ['no', false]])
}

const PODCAST_TAGS: TagMapping<'title' | 'author' | 'genres' | 'language' | 'itunesId' | 'podcastType'>[] = [
  { tag: 'tagAlbum', altTag: 'tagSeries', key: 'title' },
  { tag: 'tagAlbumArtist', altTag: 'tagArtist', key: 'author' },
  { tag: 'tagGenre', key: 'genres' },
  { tag: 'tagLanguage', key: 'language' },
  { tag: 'tagItunesId', key: 'itunesId' },
  { tag: 'tagPodcastType', key: 'podcastType' }
]

const EPISODE_TAGS: TagMapping<'description' | 'subtitle' | 'pubDate' | 'season' | 'episode' | 'title' | 'episodeType'>[] = [
  { tag: 'tagComment', altTag: 'tagDescription', key: 'description' },
  { tag: 'tagSubtitle', key: 'subtitle' },
  { tag: 'tagDate', key: 'pubDate' },
  { tag: 'tagDisc', key: 'season' },
  { tag: 'tagTrack', altTag: 'tagSeriesPart', key: 'episode' },
  { tag: 'tagTitle', key: 'title' },
  { tag: 'tagEpisodeType', key: 'episodeType' }
]

/** Each mapping whose tag (or fallback tag) is set, with the tag used and its trimmed value. */
function* readTags<Key>(metaTags: AudioMetaTagsJson, mappings: TagMapping<Key>[]): Generator<{ key: Key; tag: AudioMetaTagKey; isAltTag: boolean; value: string }> {
  for (const { tag, altTag, key } of mappings) {
    const isAltTag = !metaTags[tag] && !!altTag
    const used = isAltTag ? altTag! : tag
    const value = metaTags[used]
    if (value && typeof value === 'string') yield { key, tag: used, isAltTag, value: value.trim() }
  }
}

const splitTrimmed = (value: string, separator: string): string[] => value.split(separator).map((part) => part.trim()).filter(Boolean)

/** "Fantasy;Sci-Fi;History" => ["Fantasy", "Sci-Fi", "History"]; the first of `/` and `;` found separates. */
export function parseGenresString(genreTag: string): string[] {
  if (!genreTag) return []
  const separator = ['/', ';'].find((s) => genreTag.includes(s))
  return separator ? splitTrimmed(genreTag, separator) : [genreTag]
}

export function getTrackAndDiscNumberFromFilename({ title, publishedYear }: FilenameMetadata, { metadata: { filename, path } }: LibraryFileObject): { trackNumber: number | null; discNumber: number | null } {
  let name = basename(filename, extname(filename))
  // Legacy also means to remove the author and series, but reads keys the folder metadata does not have.
  if (title) name = name.replace(title, '')
  if (publishedYear) name = name.replace(publishedYear, 'undefined') // legacy passes no replacement

  let discNumber: number | null = null
  const disc = /\b(disc|cd) ?(\d\d?)\b/i
  const discMatch = name.match(disc)
  if (discMatch) {
    discNumber = Number(discMatch[2])
    name = name.replace(disc, '')
  }
  // A disc folder wins: /Book Title/CD01/audiofile.mp3
  const folderMatch = basename(dirname(path)).match(/^(?:cd|dis[ck])\s*(\d{1,3})$/i)
  if (folderMatch) discNumber = Number(folderMatch[1])

  const trackMatch = name.match(/\d{1,4}/)
  return { trackNumber: trackMatch ? Number(trackMatch[0]) : null, discNumber }
}

/** No step larger than 1 between sorted numbers: 1, 2, 2, 3. */
const isSequential = (nums: number[]): boolean => nums.length > 0 && nums.every((num, i) => i === 0 || !(num - nums[i - 1]! > 1))

/** Of sorted numbers. */
const countDistinct = (nums: number[]): number => nums.filter((num, i) => i === 0 || num > nums[i - 1]!).length

export class AudioFileScanner {
  constructor(private readonly sc: Pick<ScanContext, 'ctx'>) {}

  /** Sorts the files in place by disc and track number, from the tags or the file names, and numbers them from 1. */
  runSmartTrackOrder(libraryItemRelPath: string, audioFiles: AudioFileObject[]): AudioFileObject[] {
    if (!audioFiles.length) return []

    type NumberKey = 'discNumFromMeta' | 'discNumFromFilename' | 'trackNumFromMeta' | 'trackNumFromFilename'
    const sorted = (key: NumberKey) => audioFiles.map((af) => af[key]).filter((num) => num !== null).sort((a, b) => a - b)

    const discKey = (['discNumFromMeta', 'discNumFromFilename'] as const).find((key) => {
      const nums = sorted(key)
      return nums.length === audioFiles.length && isSequential(nums)
    })
    const trackKey = countDistinct(sorted('trackNumFromFilename')) > countDistinct(sorted('trackNumFromMeta')) ? 'trackNumFromFilename' : 'trackNumFromMeta'

    // A missing number counts as 0.
    const difference = (key: NumberKey, a: AudioFileObject, b: AudioFileObject) => a[key]! - b[key]!
    if (discKey) {
      logger.debug(`[AudioFileScanner] Smart track order for "${libraryItemRelPath}" using disc key ${discKey} and track key ${trackKey}`)
      audioFiles.sort((a, b) => {
        const byDisc = difference(discKey, a, b)
        return byDisc === 0 ? difference(trackKey, a, b) : byDisc
      })
    } else {
      logger.debug(`[AudioFileScanner] Smart track order for "${libraryItemRelPath}" using track key ${trackKey}`)
      audioFiles.sort((a, b) => difference(trackKey, a, b))
    }

    audioFiles.forEach((af, i) => (af.index = i + 1))
    return audioFiles
  }

  /** Null, with the reason logged, for a file that cannot be used. */
  private async scan(mediaType: 'book' | 'podcast', libraryFile: LibraryFileObject, mediaMetadata: FilenameMetadata): Promise<AudioFileObject | null> {
    const { path } = libraryFile.metadata
    const probeData = await probe(this.sc.ctx.deps().media, path)
    if ('error' in probeData && probeData.error) {
      logger.error(`[AudioFileScanner] ${probeData.error} : "${path}"`)
      return null
    }
    if ('error' in probeData || !probeData.audioStream) {
      logger.error('[AudioFileScanner] Invalid audio file no audio stream')
      return null
    }

    const audioFile = audioFileFromProbe(libraryFile, probeData)
    audioFile.trackNumFromMeta = probeData.audioMetaTags!.trackNumber
    audioFile.discNumFromMeta = probeData.audioMetaTags!.discNumber
    if (mediaType === 'book') {
      const { trackNumber, discNumber } = getTrackAndDiscNumberFromFilename(mediaMetadata, libraryFile)
      audioFile.trackNumFromFilename = trackNumber
      audioFile.discNumFromFilename = discNumber
    }
    return audioFile
  }

  /** Probes the files, a batch at a time; files that cannot be used are left out. */
  async executeMediaFileScans(mediaType: 'book' | 'podcast', scanData: LibraryItemScanData, audioLibraryFiles: LibraryFileObject[]): Promise<AudioFileObject[]> {
    const results: AudioFileObject[] = []
    for (let i = 0; i < audioLibraryFiles.length; i += PROBE_BATCH_SIZE) {
      const batch = audioLibraryFiles.slice(i, i + PROBE_BATCH_SIZE)
      const scanned = await Promise.all(batch.map((libraryFile) => this.scan(mediaType, libraryFile, scanData.mediaMetadata)))
      results.push(...scanned.filter((audioFile) => audioFile !== null))
    }
    return results
  }

  /** ffprobe's own JSON output. */
  probeAudioFile(path: string): Promise<Record<string, unknown> | { error: unknown }> {
    logger.debug(`[AudioFileScanner] Running ffprobe for audio file at "${path}"`)
    return rawProbe(this.sc.ctx.deps().media, path)
  }

  /** Metadata from the first file's tags, and chapters from all files. */
  setBookMetadataFromAudioMetaTags(audioFiles: AudioFileObject[], bookMetadata: BookScanMetadata, log: ScanLog): void {
    const { metaTags } = audioFiles[0]!
    for (const { key, isAltTag, value } of readTags(metaTags, BOOK_TAGS)) {
      if (key === 'narrators' || key === 'authors') {
        bookMetadata[key] = parseNameString(value)?.names || []
      } else if (key === 'genres') {
        bookMetadata.genres = parseGenresString(value)
      } else if (key === 'series') {
        const series = isAltTag ? seriesFromGrouping(value) : seriesFromTags(value, metaTags.tagSeriesPart, log)
        if (series.length) bookMetadata.series = series
      } else if (key === 'explicit' || key === 'abridged') {
        bookMetadata[key] = FLAG_VALUES[key].get(value.toLowerCase()) ?? bookMetadata[key]
      } else {
        bookMetadata[key] = value
      }
    }

    const chapters = this.getBookChaptersFromAudioFiles(audioFiles, log)
    if (chapters.length) bookMetadata.chapters = chapters
  }

  setPodcastMetadataFromAudioMetaTags(audioFile: AudioFileObject, podcastMetadata: PodcastScanMetadata, log: ScanLog): void {
    for (const { key, tag, value } of readTags(audioFile.metaTags, PODCAST_TAGS)) {
      if (key === 'genres') podcastMetadata.genres = parseGenresString(value)
      else podcastMetadata[key] = value
      log.addLog(LogLevel.DEBUG, cutText(`Mapping metadata to key ${tag} => ${key}: ${key === 'genres' ? podcastMetadata.genres.join(', ') : value}`))
    }
  }

  setPodcastEpisodeMetadataFromAudioMetaTags(episode: EpisodeScanFields, log: ScanLog): void {
    for (const { key, tag, value: tagValue } of readTags(episode.audioFile.metaTags, EPISODE_TAGS)) {
      let value = tagValue
      if (key === 'pubDate') {
        value = value.replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3') // YYYYMMDD, as yt-dlp writes it
        const publishedAt = new Date(value).valueOf()
        if (isNaN(publishedAt)) {
          log.addLog(LogLevel.WARN, cutText(`Mapping pubDate with tag ${tag} has invalid date "${tagValue}"`))
          continue
        }
        episode.publishedAt = publishedAt
      } else if (key === 'episodeType' && !['full', 'trailer', 'bonus'].includes(value)) {
        log.addLog(LogLevel.WARN, cutText(`Mapping episodeType with invalid value "${value}". Must be one of [full, trailer, bonus].`))
        continue
      }
      episode[key] = key === 'description' || key === 'subtitle' ? sanitize(value) : value
      log.addLog(LogLevel.DEBUG, cutText(`Mapping metadata to key ${tag} => ${key}: ${episode[key]}`))
    }
  }

  /** From OverDrive markers, else the chapters embedded in the files; of several files, one without any is a chapter itself. */
  getBookChaptersFromAudioFiles(audioFiles: AudioFileObject[], log: ScanLog): ChapterObject[] {
    const overdriveChapters = parseOverdriveMediaMarkersAsChapters(audioFiles)
    if (overdriveChapters?.length) {
      log.addLog(LogLevel.DEBUG, 'Overdrive Media Markers and preference found! Using these for chapter definitions')
      return overdriveChapters
    }

    const [first, second] = audioFiles
    if (first!.chapters?.length && (!second || sameChapters(first!, second))) {
      log.addLog(LogLevel.DEBUG, `setChapters: Using embedded chapters in first audio file ${first!.metadata?.path}`)
      return first!.chapters.map((c) => ({ ...c }))
    }
    if (!second) return []
    const usable = first!.chapters?.length ? audioFiles : withChaptersInsideFiles(audioFiles)
    if (usable.some((af) => af.chapters?.length)) log.addLog(LogLevel.DEBUG, `setChapters: Using embedded chapters from all audio files ${first!.metadata?.path}`)
    return joinChapters(usable, log)
  }
}

/** "Test Series; Series Name #1; Other Series #2" */
const seriesFromGrouping = (grouping: string) => grouping.split(';').map((part) => parseSeriesString(part.trim())).filter((series) => series !== null)

/** One series, or several when the series and series-part tags hold equally long lists: "One; Two" with "1; 2". */
function seriesFromTags(value: string, seriesPart: string | undefined, log: ScanLog): BookScanMetadata['series'] {
  if (value.includes(';') && seriesPart?.includes(';')) {
    const names = splitTrimmed(value, ';')
    const sequences = splitTrimmed(seriesPart, ';')
    if (names.length > 1 && names.length === sequences.length) {
      const series = names.map((name, i) => ({ name, sequence: sequences[i]! }))
      log.addLog(LogLevel.DEBUG, `Detected multiple series in series/series-part tags: ${series.map((s) => `${s.name} #${s.sequence}`).join(', ')}`)
      return series
    }
  }
  return [{ name: value, sequence: seriesPart || null }]
}

/** A file may hold the previous and next chapters with almost no duration (https://github.com/advplyr/audiobookshelf/issues/3361). */
const isTooShort = (c: ChapterObject) => c.end - c.start < 0.1

const sameChapters = (a: AudioFileObject, b: AudioFileObject) => a.chapters.length === b.chapters?.length && a.chapters.every((c, i) => c.title === b.chapters[i]!.title && c.start === b.chapters[i]!.start)

/**
 * For a book whose first file has no chapters. The first two files that have some hold the same ones, or a chapter starts after its file's
 * end: they are the whole book's list, whose place is not known, so none are used. Else each chapter ends with its file at the latest.
 */
function withChaptersInsideFiles(audioFiles: AudioFileObject[]): AudioFileObject[] {
  const [first, second] = audioFiles.filter((af) => af.chapters?.length)
  const wholeBook = (first && second && sameChapters(first, second)) || audioFiles.some((af) => af.duration && af.chapters?.some((c) => c.start >= af.duration! && !isTooShort(c)))
  return audioFiles.map((af) => ({ ...af, chapters: wholeBook ? [] : (af.chapters ?? []).map((c) => ({ ...c, end: Math.min(c.end, af.duration || c.end) })) }))
}

/**
 * Every file's chapters, moved to the file's place in the book. A file without any that can be used is one chapter, titled by its title
 * tag when every file has one and all differ, else by file name.
 */
function joinChapters(audioFiles: AudioFileObject[], log: ScanLog): ChapterObject[] {
  const titleTags = new Set(audioFiles.map((af) => af.metaTags?.tagTitle).filter(Boolean))
  const useTitleTags = titleTags.size === audioFiles.length

  const chapters: ChapterObject[] = []
  let startTime = 0
  for (const { duration, metadata, metaTags, chapters: embedded } of audioFiles) {
    if (!duration) continue
    const countBefore = chapters.length
    embedded?.forEach((c, i) => {
      if (isTooShort(c)) {
        log.addLog(LogLevel.WARN, `Audio file "${metadata.filename}" Chapter "${c.title}" (index ${i}) has invalid duration of ${c.end - c.start} seconds. Skipping this chapter.`)
        return
      }
      chapters.push({ ...c, id: chapters.length, start: c.start + startTime, end: c.end + startTime })
    })
    if (chapters.length === countBefore) {
      const id = chapters.length
      const fileTitle = metadata.filename ? basename(metadata.filename, extname(metadata.filename)) : `Chapter ${id}`
      chapters.push({ id, start: startTime, end: startTime + duration, title: useTitleTags ? metaTags.tagTitle! : fileTitle })
    }
    startTime += duration
  }
  return chapters
}
