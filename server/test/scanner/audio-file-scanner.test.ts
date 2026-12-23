import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, extname, join } from 'node:path'
import { loadConfig } from '../../src/config'
import type { AudioFileObject, AudioMetaTagsJson, ChapterObject, LibraryFileObject } from '../../src/db/json-types'
import { FfmpegRunner } from '../../src/media/ffmpeg'
import type { PortContext } from '../../src/ports/context'
import { getTrackAndDiscNumberFromFilename, parseGenresString } from '../../src/scanner/audio-file-scanner'
import { createScanContext } from '../../src/scanner/context'
import { LibraryItemScanData } from '../../src/scanner/library-item-scan-data'
import type { ScanLog } from '../../src/scanner/scan-log'
import { buildLibraryFile, type FilenameMetadata } from '../../src/scanner/scandir'
import type { BookScanMetadata, EpisodeScanFields, PodcastScanMetadata } from '../../src/scanner/types'
import { silenceConsole, warningsOf } from './log-lines'

setDefaultTimeout(30_000) // the first run of a cold ffprobe binary can take longer than Bun's 5 s

interface LegacyScanner {
  runSmartTrackOrder(relPath: string, files: AudioFileObject[]): AudioFileObject[]
  getTrackAndDiscNumberFromFilename(metadata: FilenameMetadata, file: LibraryFileObject): { trackNumber: number | null; discNumber: number | null }
  executeMediaFileScans(mediaType: string, data: LibraryItemScanData, files: LibraryFileObject[]): Promise<Array<{ toJSON(): AudioFileObject }>>
  probeAudioFile(path: string): Promise<unknown>
  setBookMetadataFromAudioMetaTags(files: AudioFileObject[], metadata: BookScanMetadata, log: ScanLog): void
  setPodcastMetadataFromAudioMetaTags(file: AudioFileObject, metadata: PodcastScanMetadata, log: ScanLog): void
  setPodcastEpisodeMetadataFromAudioMetaTags(episode: EpisodeScanFields, log: ScanLog): void
  getBookChaptersFromAudioFiles(files: AudioFileObject[], log: ScanLog): ChapterObject[]
  parseGenresString(genres: string): string[]
}
// Legacy's module is the oracle: run in-process on the same input (it reads FFPROBE_PATH, else `ffprobe` on PATH, like the runner).
// @ts-expect-error legacy CommonJS, no types
const legacyModule = (await import('../../../legacy/server/scanner/AudioFileScanner')).default
// Legacy takes the book's title first; the port does not need it (upstream #5639).
const legacy: LegacyScanner = Object.assign(Object.create(legacyModule), {
  setBookMetadataFromAudioMetaTags: (...args: unknown[]) => legacyModule.setBookMetadataFromAudioMetaTags('Folder Title', ...args),
  getBookChaptersFromAudioFiles: (...args: unknown[]) => legacyModule.getBookChaptersFromAudioFiles('Folder Title', ...args)
})

silenceConsole()

const MEDIA = join(import.meta.dir, '../fixtures/media')
const CONTRACT_MEDIA = join(import.meta.dir, '../../../contract/fixtures/media')
const BOOK_1 = join(CONTRACT_MEDIA, 'books/Author One/Series A/Book 1')
const BOOK_SOLO = join(CONTRACT_MEDIA, 'books/Author Two/Book Solo')
const PODCAST = join(CONTRACT_MEDIA, 'podcasts/Fixture Podcast')

const contextWith = (media: Pick<FfmpegRunner, 'ffprobeJson'>) => createScanContext({ deps: () => ({ media }) } as unknown as PortContext)
const scanner = contextWith(new FfmpegRunner({ config: loadConfig({ FFMPEG_PATH: process.env.FFMPEG_PATH, FFPROBE_PATH: process.env.FFPROBE_PATH }) })).audioFiles

const scanData = (libraryFiles: LibraryFileObject[], mediaMetadata: FilenameMetadata, mediaType: 'book' | 'podcast' = 'book') =>
  new LibraryItemScanData({ libraryFolderId: 'f', libraryId: 'l', mediaType, ino: '1', mtimeMs: 1, ctimeMs: 1, birthtimeMs: 1, path: '/lib/x', relPath: 'x', isFile: false, mediaMetadata, libraryFiles })

/** An audio file as the scanner makes it, with only what a test sets. */
function audioFile(name: string, fields: Partial<AudioFileObject> = {}): AudioFileObject {
  const metadata = { filename: name, ext: extname(name), path: `/lib/x/${name}`, relPath: name, size: 1, mtimeMs: 1, ctimeMs: 1, birthtimeMs: 1 }
  return { index: 0, ino: name, metadata, trackNumFromMeta: null, discNumFromMeta: null, trackNumFromFilename: null, discNumFromFilename: null, duration: 10, chapters: [], metaTags: {}, ...fields } as AudioFileObject
}

/** Runs one side on its own copy of the input, and keeps its scan log lines. */
function logged<T>(run: (log: ScanLog) => T): { result: T; lines: unknown[][] } {
  const lines: unknown[][] = []
  const result = run({ addLog: (...line: unknown[]) => lines.push(line) } as unknown as ScanLog)
  return { result, lines }
}

/** Same result, same key order, same scan log lines. */
function expectSame<T>(run: (side: typeof scanner | LegacyScanner, log: ScanLog) => T): { result: T; lines: unknown[][] } {
  const port = logged((log) => run(scanner, log))
  const old = logged((log) => run(legacy, log))
  expect(port).toEqual(old)
  expect(JSON.stringify(port)).toBe(JSON.stringify(old))
  return port
}

const bookMetadata = (): BookScanMetadata => ({
  title: 'Folder Title',
  titleIgnorePrefix: undefined,
  subtitle: undefined,
  publishedYear: undefined,
  publisher: undefined,
  description: undefined,
  isbn: undefined,
  asin: undefined,
  language: undefined,
  narrators: [],
  genres: [],
  tags: [],
  authors: [],
  series: [],
  chapters: [],
  explicit: undefined,
  abridged: undefined,
  coverPath: undefined
})
const podcastMetadata = (): PodcastScanMetadata => ({
  title: 'Folder Title',
  titleIgnorePrefix: undefined,
  author: undefined,
  releaseDate: undefined,
  feedURL: undefined,
  imageURL: undefined,
  description: undefined,
  itunesPageURL: undefined,
  itunesId: undefined,
  itunesArtistId: undefined,
  language: undefined,
  podcastType: undefined,
  explicit: undefined,
  tags: [],
  genres: []
})
const episodeFields = (file: AudioFileObject): EpisodeScanFields => ({ title: 'File name', subtitle: null, season: null, episode: null, episodeType: null, pubDate: null, publishedAt: null, description: null, audioFile: file, chapters: [] })

const bookFromTags = (files: AudioFileObject[]) =>
  expectSame((side, log) => {
    const metadata = bookMetadata()
    side.setBookMetadataFromAudioMetaTags(structuredClone(files), metadata, log)
    return metadata
  })
const podcastFromTags = (file: AudioFileObject) =>
  expectSame((side, log) => {
    const metadata = podcastMetadata()
    side.setPodcastMetadataFromAudioMetaTags(structuredClone(file), metadata, log)
    return metadata
  })
const episodeFromTags = (file: AudioFileObject) =>
  expectSame((side, log) => {
    const episode = episodeFields(structuredClone(file))
    side.setPodcastEpisodeMetadataFromAudioMetaTags(episode, log)
    return episode
  })
const chaptersOf = (files: AudioFileObject[]) => expectSame((side, log) => side.getBookChaptersFromAudioFiles(structuredClone(files), log))

/** The two sides probe a moment apart. */
const withoutTimes = (files: AudioFileObject[]) => JSON.stringify(files.map((af) => ({ ...af, addedAt: 0, updatedAt: 0 })))

describe('oracle: files probed with ffprobe', () => {
  const sets: Array<[name: string, dir: string, files: string[], mediaType: 'book' | 'podcast', metadata: FilenameMetadata]> = [
    ['Book 1', BOOK_1, ['01.mp3', '02.mp3'], 'book', { title: 'Book 1' }],
    ['Book Solo', BOOK_SOLO, ['book.m4b'], 'book', { title: 'Book Solo' }],
    ['Fixture Podcast', PODCAST, ['ep1.mp3'], 'podcast', { title: 'Fixture Podcast' }],
    ['tiny.mp3', MEDIA, ['tiny.mp3'], 'book', { title: 'tiny' }],
    ['tiny-chapters.m4b', MEDIA, ['tiny-chapters.m4b'], 'book', { title: 'tiny' }]
  ]
  test.each(sets)('%s: scanned, ordered and read as legacy', async (_name, dir, names, mediaType, metadata) => {
    const files = await buildLibraryFile(dir, names)
    const data = scanData(files, metadata, mediaType)
    const port = await scanner.executeMediaFileScans(mediaType, data, files)
    const old = (await legacy.executeMediaFileScans(mediaType, data, files)).map((af) => af.toJSON())
    expect(port).toHaveLength(names.length)
    expect(withoutTimes(port)).toBe(withoutTimes(old))

    expectSame((side) => side.runSmartTrackOrder('x', structuredClone(port)))
    bookFromTags(port)
    podcastFromTags(port[0]!)
    episodeFromTags(port[0]!)
    chaptersOf(port)
  })

  test('a file that is not media and a missing one are logged and left out', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'abs-audio-scan-'))
    try {
      writeFileSync(join(dir, 'broken.mp3'), 'not media\n')
      const files = [...(await buildLibraryFile(dir, ['broken.mp3', 'missing.mp3'])), ...(await buildLibraryFile(BOOK_1, ['01.mp3']))]
      const data = scanData(files, { title: 'x' })
      const port = await warningsOf(() => scanner.executeMediaFileScans('book', data, files))
      const old = await warningsOf(() => legacy.executeMediaFileScans('book', data, files))
      expect(port.result.map((af) => af.metadata.filename)).toEqual(['01.mp3'])
      // The files are probed at the same time, so the lines come in any order.
      expect(port.lines.map(String).sort()).toEqual(old.lines.map(String).sort())
      expect(port.lines).toHaveLength(2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('probeAudioFile answers the raw ffprobe output', async () => {
    const file = join(MEDIA, 'tiny.mp3')
    expect(await scanner.probeAudioFile(file)).toEqual((await legacy.probeAudioFile(file)) as Record<string, unknown>)
  })
})

test('probes at most 32 files at a time and keeps their order', async () => {
  let running = 0
  let most = 0
  const { audioFiles } = contextWith({
    ffprobeJson: async (file) => {
      most = Math.max(most, ++running)
      await Bun.sleep(file.endsWith('/0.mp3') ? 5 : 1)
      running--
      return { format: { duration: '1', tags: {} }, streams: [{ index: 0, codec_type: 'audio', codec_name: 'mp3' }] }
    }
  })
  const files = Array.from({ length: 40 }, (_, i) => audioFile(`${i}.mp3`) as unknown as LibraryFileObject)
  const scanned = await audioFiles.executeMediaFileScans('book', scanData(files, { title: 'x' }), files)
  expect(scanned.map((af) => af.trackNumFromFilename)).toEqual(files.map((_, i) => i))
  expect(most).toBe(32)
})

describe('oracle: runSmartTrackOrder', () => {
  type Numbers = [trackMeta: number | null, trackFile: number | null, discMeta: number | null, discFile: number | null]
  const same = (track: number | null): Numbers => [track, track, null, null]
  const cases: Array<[string, Numbers[], string[]]> = [
    ['10, 2, 1', [same(10), same(2), same(1)], ['c', 'b', 'a']],
    ['1, 1, 2 (dupes)', [same(1), same(1), same(2)], ['a', 'b', 'c']],
    ['disc numbers only', [[null, null, 2, null], [null, null, 1, null], [null, null, 3, null]], ['b', 'a', 'c']],
    ['disc numbers from folders', [[null, 1, null, 2], [null, 2, null, 1], [null, 1, null, 1]], ['c', 'b', 'a']],
    ['disc numbers with a gap', [[1, null, 4, null], [2, null, 1, null], [3, null, 2, null]], ['a', 'b', 'c']],
    ['a disc number missing', [[3, null, 1, null], [2, null, null, null], [1, null, 1, null]], ['c', 'b', 'a']],
    ['no numbers', [same(null), same(null), same(null)], ['a', 'b', 'c']],
    ['more distinct numbers in file names than in tags', [[1, 3, null, null], [1, 2, null, null], [1, 1, null, null]], ['c', 'b', 'a']]
  ]
  test.each(cases)('%s', (_name, numbers, expected) => {
    const files = numbers.map(([trackNumFromMeta, trackNumFromFilename, discNumFromMeta, discNumFromFilename], i) => audioFile('abc'[i]!, { trackNumFromMeta, trackNumFromFilename, discNumFromMeta, discNumFromFilename }))
    const { result } = expectSame((side) => side.runSmartTrackOrder('x', structuredClone(files)))
    expect(result.map((af) => af.ino)).toEqual(expected)
    expect(result.map((af) => af.index)).toEqual([1, 2, 3])
  })

  test('no files', () => {
    expect(expectSame((side) => side.runSmartTrackOrder('x', [])).result).toEqual([])
  })
})

describe('oracle: getTrackAndDiscNumberFromFilename', () => {
  const paths = ['01.mp3', 'Book 12 - 03.mp3', 'Disc 2 Track 07.mp3', 'cd3 04.mp3', 'CD1/05.mp3', 'disk 012/06.mp3', 'Disc 4/cd 2 - 08.mp3', '1999 - 09.mp3', '1999.mp3', 'My Book 7.mp3', '12345.mp3', 'no number.mp3', 'discount 5.mp3', '1999CD2.mp3', 'Author 9 - 4.mp3']
  test.each(paths)('%p', (path) => {
    const file = { metadata: { filename: basename(path), path: `/lib/My Book 7/${path}` } } as LibraryFileObject
    for (const metadata of [{ title: 'My Book 7' }, { title: 'Book 12', publishedYear: '1999' }, { title: '' }, { title: 'x', authors: ['Author 9'], seriesName: 'Author 9' }]) {
      expect(getTrackAndDiscNumberFromFilename(metadata, file)).toEqual(legacy.getTrackAndDiscNumberFromFilename(metadata, file))
    }
  })
})

test.each(['Fantasy;Sci-Fi; History;', 'Fantasy / Sci-Fi', 'A//B', 'A/B;C', 'Fantasy', ';', ''])('oracle: parseGenresString(%p)', (genres) => {
  expect(parseGenresString(genres)).toEqual(legacy.parseGenresString(genres))
})

const HTML = '<p onclick="x">Hi<script>bad()</script></p>'

describe('oracle: metadata from tags', () => {
  const all: AudioMetaTagsJson = {
    tagAlbum: ' Album ', tagTitle: 'Title', tagArtist: 'Doe, Jane & Smith, John', tagAlbumArtist: 'Album Artist', tagComposer: 'Reader One, Reader Two', tagDescription: 'Description', tagComment: HTML,
    tagPublisher: 'Publisher', tagDate: '2020-02-03', tagSubtitle: '<b>Sub</b><img src=x onerror=y>', tagGenre: 'Fantasy; Sci-Fi', tagSeries: 'Series', tagSeriesPart: '1.5', tagGrouping: 'Other #2',
    tagIsbn: '978', tagLanguage: 'en', tagASIN: 'B0', tagItunesId: '42', tagPodcastType: 'serial', tagEpisodeType: 'bonus', tagDisc: '2', tagTrack: '7'
  }
  const cases: Array<[string, AudioMetaTagsJson]> = [
    ['every tag', all],
    ['no tags', {}],
    ['fallback tags', { tagComment: HTML, tagTitle: 'Title', tagAlbumArtist: 'Album Artist', tagSeriesPart: '3' }],
    ['the other fallback tags', { tagSeries: 'Series', tagArtist: 'Artist', tagDescription: HTML }],
    ['blank tags', { tagAlbum: ' ', tagArtist: ' ', tagComposer: ' ', tagGenre: ' ', tagSeries: ' ', tagComment: ' ', tagDate: ' ', tagEpisodeType: ' ' }],
    ['series in the grouping tag', { tagGrouping: 'Test Series; Series Name #1; Other Series #2' }],
    ['an empty grouping list', { tagGrouping: ';' }],
    ['several series with parts', { tagSeries: 'One; Two', tagSeriesPart: '1; 2' }],
    ['several series, parts do not match', { tagSeries: 'One; Two', tagSeriesPart: '1; 2; 3' }],
    ['several series, one part', { tagSeries: 'One; Two', tagSeriesPart: '1' }],
    ['a date that is not one, an unknown episode type', { tagDate: 'someday', tagEpisodeType: 'extra' }],
    ['names every object inherits', { tagArtist: 'constructor', tagGenre: '__proto__;toString', tagSeries: '__proto__' }]
  ]
  test.each(cases)('%s', (_name, metaTags) => {
    const file = audioFile('a.mp3', { metaTags })
    bookFromTags([file])
    podcastFromTags(file)
    episodeFromTags(file)
  })

  test('an episode description is sanitized', () => {
    expect(episodeFromTags(audioFile('a.mp3', { metaTags: { tagComment: HTML } })).result.description).toBe('<p>Hi</p>')
  })
})

// Difference (porting/scanner.md, upstream #5250): legacy reads neither tag.
test.each<[AudioMetaTagsJson, explicit: boolean | undefined, abridged: boolean | undefined]>([
  [{ tagItunesAdvisory: '1', tagAbridged: '1' }, true, true],
  [{ tagItunesAdvisory: '0', tagAbridged: '0' }, false, false],
  [{ tagItunesAdvisory: '2', tagAbridged: 'No' }, false, false],
  [{ tagItunesAdvisory: '4' }, true, undefined],
  [{ tagAbridged: ' TRUE ' }, undefined, true],
  [{ tagAbridged: 'false' }, undefined, false],
  [{ tagItunesAdvisory: 'constructor', tagAbridged: '2' }, undefined, undefined]
])('explicit and abridged from %p', (metaTags, explicit, abridged) => {
  const metadata = bookMetadata()
  scanner.setBookMetadataFromAudioMetaTags([audioFile('a.m4b', { metaTags })], metadata, { addLog: () => {} } as unknown as ScanLog)
  expect(metadata).toEqual({ ...bookMetadata(), explicit, abridged })
})

// Difference (porting/scanner.md, upstream #5192): legacy rejects this date, which yt-dlp writes. The feed parses `pubDate` again.
test('an episode date written YYYYMMDD', () => {
  const run = (side: typeof scanner | LegacyScanner, tagDate: string) =>
    logged((log) => {
      const episode = episodeFields(audioFile('a.mp3', { metaTags: { tagDate } }))
      side.setPodcastEpisodeMetadataFromAudioMetaTags(episode, log)
      return [episode.pubDate, episode.publishedAt]
    })
  expect(run(legacy, '20250115').result).toEqual([null, null])
  expect(run(scanner, '20250115').result).toEqual(['2025-01-15', Date.UTC(2025, 0, 15)])
  const invalid = run(scanner, '20251399')
  expect(invalid).toEqual(run(legacy, '20251399'))
  expect(invalid.result).toEqual([null, null])
  for (const tagDate of ['2025', '2025-01-15', '202501151', 'Wed, 15 Jan 2025 10:00:00 GMT']) expect(run(scanner, tagDate)).toEqual(run(legacy, tagDate))
})

describe('oracle: getBookChaptersFromAudioFiles', () => {
  const chapters = (...titles: string[]): ChapterObject[] => titles.map((title, id) => ({ id, start: id * 5, end: id * 5 + 5, title }))
  const titled = (name: string, tagTitle?: string, duration = 10) => audioFile(name, { duration, metaTags: tagTitle ? { tagTitle } : {} })
  const cases: Array<[string, AudioFileObject[], count: number]> = [
    ['one file without chapters', [audioFile('a.mp3')], 0],
    ['one file with chapters', [audioFile('a.mp3', { chapters: chapters('A', 'B') })], 2],
    ['the same chapters in every file', [audioFile('a.mp3', { chapters: chapters('A', 'B') }), audioFile('b.mp3', { chapters: chapters('A', 'B') })], 2],
    ['the same chapters in the first two files only', [audioFile('a.mp3', { chapters: chapters('A') }), audioFile('b.mp3', { chapters: chapters('A') }), audioFile('c.mp3', { chapters: chapters('C') })], 1],
    ['different chapters', [audioFile('a.mp3', { chapters: chapters('A', 'B') }), audioFile('b.mp3', { chapters: chapters('C', 'D') })], 4],
    ['a chapter with no duration is skipped', [audioFile('a.mp3', { chapters: chapters('A', 'B') }), audioFile('b.mp3', { chapters: [{ id: 0, start: 0, end: 0.05, title: 'B' }, { id: 1, start: 0.05, end: 9, title: 'C' }] })], 3],
    ['a file with no duration', [audioFile('a.mp3', { chapters: chapters('A') }), audioFile('b.mp3', { chapters: chapters('B'), duration: 0 }), audioFile('c.mp3', { chapters: chapters('C') })], 2],
    ['file names as titles', [titled('01 One.mp3'), titled('02 Two.mp3', 'Two')], 2],
    ['unique title tags', [titled('01.mp3', 'One'), titled('02.mp3', 'Two', 0), titled('03.mp3', 'Three', 2.5)], 2],
    ['title tags that repeat', [titled('01.mp3', 'One'), titled('02.mp3', 'One')], 2],
    ['a file without a name', [titled(''), titled('02.mp3')], 2]
  ]
  test.each(cases)('%s', (_name, files, count) => {
    expect(chaptersOf(files).result).toHaveLength(count)
    bookFromTags(files)
  })

  // Difference (porting/scanner.md, upstream #5639): legacy names every chapter by its file as soon as one title tag is the book's title.
  test('a title tag that is the book title is a title like any other', () => {
    const titlesOf = (side: typeof scanner | LegacyScanner, files: AudioFileObject[]) => logged((log) => side.getBookChaptersFromAudioFiles(files, log)).result.map((c) => c.title)
    const files = [titled('01.mp3', 'Folder Title'), titled('02.mp3', 'Two')]
    expect(titlesOf(legacy, files)).toEqual(['01', '02'])
    expect(titlesOf(scanner, files)).toEqual(['Folder Title', 'Two'])
    expect(titlesOf(scanner, [titled('01.mp3', 'Folder Title'), titled('02.mp3', 'Folder Title')])).toEqual(['01', '02'])
  })

  // Difference (porting/scanner.md, upstream #5847): legacy looks for embedded chapters in the first file only, and leaves a gap for a later file without any.
  test('files with and without embedded chapters: one chapter for each file without', () => {
    const run = (side: typeof scanner | LegacyScanner, files: AudioFileObject[]) => logged((log) => side.getBookChaptersFromAudioFiles(structuredClone(files), log)).result.map((c) => [c.id, c.start, c.end, c.title])
    const intro = titled('00 Intro.mp3', 'Intro', 3)
    const middle = audioFile('01.mp3', { chapters: chapters('A', 'B'), metaTags: { tagTitle: 'One' } })
    const outro = titled('02 Outro.mp3', 'Outro', 2)

    expect(run(legacy, [intro, middle, outro]).map((c) => c[3])).toEqual(['Intro', 'One', 'Outro'])
    expect(run(scanner, [intro, middle, outro])).toEqual([[0, 0, 3, 'Intro'], [1, 3, 8, 'A'], [2, 8, 13, 'B'], [3, 13, 15, 'Outro']])
    expect(run(legacy, [middle, outro])).toEqual([[0, 0, 5, 'A'], [1, 5, 10, 'B']])
    expect(run(scanner, [middle, outro])).toEqual([[0, 0, 5, 'A'], [1, 5, 10, 'B'], [2, 10, 12, 'Outro']])
    // Titles follow the same rule as when no file has chapters: by file name unless every file has its own title tag.
    expect(run(scanner, [titled('00 Intro.mp3'), middle])[0]).toEqual([0, 0, 10, '00 Intro'])
    // A file without a duration has no place in the book.
    expect(run(scanner, [titled('00.mp3', 'Zero', 0), middle, outro]).map((c) => c[3])).toEqual(['A', 'B', 'Outro'])
  })

  test('an intro without chapters before files with chapters: no chapter outside the book', () => {
    const run = (side: typeof scanner | LegacyScanner, files: AudioFileObject[]) => logged((log) => side.getBookChaptersFromAudioFiles(structuredClone(files), log)).result
    const intro = titled('00.mp3', 'Intro', 3)
    const embedded = (name: string, ...list: Array<[start: number, end: number, title: string]>) => audioFile(name, { chapters: list.map(([start, end, title], id) => ({ id, start, end, title })), metaTags: { tagTitle: name } })
    const whole: Array<[number, number, string]> = [[0, 10, 'C1'], [10, 20, 'C2'], [20, 30, 'C3']]

    // The book's whole list in every file, or in one: one chapter for each file, as legacy.
    for (const files of [
      [intro, embedded('1', ...whole), embedded('2', ...whole), embedded('3', ...whole)],
      [intro, titled('1.mp3', 'One'), embedded('2', ...whole), embedded('3', ...whole)],
      [intro, embedded('1', ...whole), titled('2.mp3', 'Two')]
    ]) {
      expect(run(scanner, files)).toEqual(run(legacy, files))
      expect(run(scanner, files)).toHaveLength(files.length)
      expect(run(scanner, files).at(-1)!.end).toBe(files.reduce((sum, af) => sum + af.duration!, 0))
    }
    // An end a little past the file's own is cut there.
    expect(run(scanner, [intro, embedded('1', [0, 5, 'A'], [5, 10.02, 'B'])]).map((c) => [c.start, c.end, c.title])).toEqual([[0, 3, 'Intro'], [3, 8, 'A'], [8, 13, 'B']])
    // The next chapter with almost no duration, at the file's very end, does not make it the whole book's list.
    const split = [intro, embedded('1', [0, 4, 'C1'], [4, 10, 'C2'], [10, 10.02, 'C3']), embedded('2', [0, 0.05, 'C2'], [0.05, 10, 'C3'])]
    expect(run(scanner, split).map((c) => [c.start, c.end, c.title])).toEqual([[0, 3, 'Intro'], [3, 7, 'C1'], [7, 13, 'C2'], [13.05, 23, 'C3']])
    // A file whose chapters are all too short to use counts as one without any.
    expect(run(scanner, [intro, embedded('1', [0, 0.05, 'x']), embedded('2', [0, 10, 'Real'])]).map((c) => [c.start, c.end, c.title])).toEqual([[0, 3, 'Intro'], [3, 13, '1'], [13, 23, 'Real']])
  })

  test('OverDrive markers win over embedded chapters', () => {
    const tagged = JSON.parse(readFileSync(join(import.meta.dir, '../fixtures/scanner/overdrive-tags.json'), 'utf8')) as Array<Partial<AudioFileObject>>
    const files = tagged.map((fields, i) => audioFile(`${i}.mp3`, { chapters: chapters('Embedded'), ...fields }))
    const { result, lines } = chaptersOf(files)
    expect(result.map((c) => c.title)).not.toContain('Embedded')
    expect(result.length).toBeGreaterThan(0)
    expect(lines).toHaveLength(1)
    bookFromTags(files)
  })
})

// Security fix (porting/scanner.md): legacy throws out of the scan.
test.each(['<Marker><Name>A</Name></Marker>', '<Marker><Name>A</Name><Time a="1">0:01</Time></Marker>'])('OverDrive markers that cannot be read (%s): the embedded or per-file chapters are used', (marker) => {
  const metaTags = { tagAlbum: 'Album', tagOverdriveMediaMarker: `<Markers>${marker}</Markers>` }
  const embedded = [audioFile('a.mp3', { metaTags, chapters: [{ id: 0, start: 0, end: 10, title: 'Embedded' }] })]
  const perFile = [audioFile('01.mp3', { metaTags }), audioFile('02.mp3', { metaTags })]
  for (const [files, titles] of [[embedded, ['Embedded']], [perFile, ['01', '02']]] as const) {
    const run = (side: typeof scanner | LegacyScanner) =>
      logged((log) => {
        const metadata = bookMetadata()
        side.setBookMetadataFromAudioMetaTags(structuredClone(files) as AudioFileObject[], metadata, log)
        return metadata
      }).result
    expect(() => run(legacy)).toThrow(TypeError)
    const metadata = run(scanner)
    expect(metadata.title).toBe('Album')
    expect(metadata.chapters.map((c) => c.title)).toEqual([...titles])
  }
})

test('createScanContext reads nothing from the ports or deps', () => {
  const unread = () => {
    throw new Error('read too early')
  }
  const sc = createScanContext({ ports: unread, deps: unread } as unknown as PortContext)
  expect(sc.audioFiles).toBeDefined()
  expect(sc.books).toBeDefined()
  expect(sc.podcasts).toBeDefined()
})
