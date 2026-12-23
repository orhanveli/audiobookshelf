import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AudioFileObject, LibraryFileObject } from '../../src/db/json-types'
import type { PortContext } from '../../src/ports/context'
import { getBookMetadataFromScanData } from '../../src/scanner/book-metadata'
import { createScanContext } from '../../src/scanner/context'
import { LibraryItemScanData, type LibraryItemScanDataInput } from '../../src/scanner/library-item-scan-data'
import { scanPodcastMetadataFile } from '../../src/scanner/metadata-files'
import type { EbookScanData } from '../../src/scanner/parsers/ebook'
import { buildLibraryFile, type FilenameMetadata } from '../../src/scanner/scandir'
import type { ScanLog } from '../../src/scanner/scan-log'
import type { BookScanMetadata, PodcastScanMetadata } from '../../src/scanner/types'
import { silenceConsole, warningsOf } from './log-lines'

// Legacy modules are the oracle, run in-process on the same input: these parts of BookScanner do not query the database.
// @ts-expect-error legacy CommonJS, no types
const legacyBooks = (await import('../../../legacy/server/scanner/BookScanner')).default as {
  getBookMetadataFromScanData(audioFiles: AudioFileObject[], ebook: EbookScanData | null, data: unknown, log: ScanLog, settings: object, id?: string | null): Promise<BookScanMetadata>
}
// @ts-expect-error legacy CommonJS, no types
const legacyAbsFile = (await import('../../../legacy/server/scanner/AbsMetadataFileScanner')).default as { scanPodcastMetadataFile(log: ScanLog, data: unknown, metadata: PodcastScanMetadata, id?: string | null): Promise<void> }
// @ts-expect-error legacy CommonJS, no types
const LegacyScanData = (await import('../../../legacy/server/scanner/LibraryItemScanData')).default as new (data: unknown) => unknown
// @ts-expect-error legacy CommonJS, no types
const LegacyLibraryFile = (await import('../../../legacy/server/objects/files/LibraryFile')).default as new (file: unknown) => LibraryFileObject
// @ts-expect-error legacy CommonJS, no types
const legacyLibraryModel = (await import('../../../legacy/server/models/Library')).default as { defaultMetadataPrecedence: string[] }
// @ts-expect-error legacy CommonJS, no types
const legacySanitizer = (await import('../../../legacy/server/utils/htmlSanitizer')).default as { sanitize(html: string): string }

const FIXTURES = join(import.meta.dir, '../fixtures/scanner')
const ITEM_ID = '11111111-1111-4111-8111-111111111111'
const DEFAULT = legacyLibraryModel.defaultMetadataPrecedence
const sortingPrefixes = ['the', 'a']

const root = mkdtempSync(join(tmpdir(), 'abs-book-metadata-'))
const metadataPath = join(root, 'metadata')
const sc = createScanContext({ config: { metadataPath }, settings: { serverSettings: { sortingPrefixes } } } as unknown as PortContext)

const legacyGlobal = globalThis as { MetadataPath?: string; ServerSettings?: object }
const previous = { MetadataPath: legacyGlobal.MetadataPath, ServerSettings: legacyGlobal.ServerSettings }
beforeAll(() => {
  Object.assign(legacyGlobal, { MetadataPath: metadataPath, ServerSettings: { sortingPrefixes } })
})
afterAll(() => {
  Object.assign(legacyGlobal, previous)
})
silenceConsole()

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(root, 'book-'))
})

const FOLDER: FilenameMetadata = { title: 'The Folder Title', subtitle: 'Folder Subtitle', asin: 'B00FOLDER0', authors: ['Folder Author'], narrators: ['Folder Narrator'], seriesName: 'Folder Series', seriesSequence: '4', publishedYear: '1999' }

/** Writes `files` ("@name" copies a fixture) and answers the scan data input of that folder. */
async function scanInput(files: Record<string, string>, mediaMetadata = FOLDER, mediaType: 'book' | 'podcast' = 'book'): Promise<LibraryItemScanDataInput> {
  for (const [name, content] of Object.entries(files)) {
    if (content.startsWith('@')) cpSync(join(FIXTURES, content.slice(1)), join(dir, name))
    else writeFileSync(join(dir, name), content)
  }
  const libraryFiles = await buildLibraryFile(dir, Object.keys(files))
  return { libraryFolderId: 'f', libraryId: 'l', mediaType, ino: '1', mtimeMs: 1, ctimeMs: 1, birthtimeMs: 1, path: dir, relPath: 'x', isFile: false, mediaMetadata, libraryFiles }
}

const legacyData = (input: LibraryItemScanDataInput) => new LegacyScanData({ ...structuredClone(input), libraryFiles: input.libraryFiles.map((lf) => new LegacyLibraryFile(structuredClone(lf))) })

function audioFile(metaTags: AudioFileObject['metaTags'], fields: Partial<AudioFileObject> = {}): AudioFileObject {
  const metadata = { filename: '01.mp3', ext: '.mp3', path: '/x/01.mp3', relPath: '01.mp3', size: 1, mtimeMs: 1, ctimeMs: 1, birthtimeMs: 1 }
  return { index: 1, ino: '1', metadata, duration: 10, chapters: [], metaTags, ...fields } as AudioFileObject
}

/** Runs one side, keeping its scan log and its WARN/ERROR lines. */
async function logged<T>(run: (log: ScanLog) => Promise<T>) {
  const scanLog: unknown[][] = []
  const { result, lines } = await warningsOf(() => run({ addLog: (...line: unknown[]) => scanLog.push(line) } as unknown as ScanLog))
  return { result, lines, scanLog }
}

interface Extra {
  audioFiles?: AudioFileObject[]
  ebook?: EbookScanData | null
  id?: string | null
}

/** Same metadata (key order included) and same log lines from both sides. */
async function bookBoth(input: LibraryItemScanDataInput, metadataPrecedence: string[] | undefined, { audioFiles = [], ebook = null, id }: Extra = {}) {
  const port = await logged((log) => getBookMetadataFromScanData(sc, structuredClone(audioFiles), structuredClone(ebook), new LibraryItemScanData(structuredClone(input)), log, { metadataPrecedence }, id))
  // Legacy's own default needs the database: pass it.
  const old = await logged((log) => legacyBooks.getBookMetadataFromScanData(structuredClone(audioFiles), structuredClone(ebook), legacyData(input), log, { metadataPrecedence: metadataPrecedence ?? DEFAULT }, id))
  expect(port).toEqual(old)
  expect(Object.keys(port.result)).toEqual(Object.keys(old.result))
  expect(JSON.stringify(port.result)).toBe(JSON.stringify(old.result))
  return port
}

const ALL_FILES = { 'metadata.json': '@metadata.json', 'book.opf': '@book.opf', 'book.nfo': '@book.nfo', 'desc.txt': '\n Text description \n', 'reader.txt': 'Reader One, Reader Two\r\nsecond line', 'art.jpg': '1', 'cover.png': '2' }
const TAGS = { tagAlbum: 'Tag Title', tagArtist: 'Tag Author', tagComposer: 'Tag Narrator', tagGenre: 'A/B', tagSeries: 'Tag Series', tagSeriesPart: '9', tagDescription: 'Tag description', tagDate: '2001' }

describe('oracle: same metadata as legacy', () => {
  test.each(DEFAULT)('%s alone', async (source) => {
    const { result } = await bookBoth(await scanInput(ALL_FILES), [source], { audioFiles: [audioFile(TAGS, { chapters: [{ id: 0, start: 0, end: 10, title: 'One' }] })] })
    // Each source sets something of its own.
    expect(result).toMatchObject(
      {
        folderStructure: { title: 'The Folder Title', titleIgnorePrefix: 'Folder Title', series: [{ name: 'Folder Series', sequence: '4' }] },
        audioMetatags: { title: 'Tag Title', genres: ['A', 'B'], chapters: [{ title: 'One' }] },
        nfoFile: { subtitle: 'A Tale of Fixtures', series: [{ name: 'Example Saga', sequence: '2' }], publishedYear: '2019' },
        txtFiles: { description: 'Text description', narrators: ['Reader One', 'Reader Two'] },
        opfFile: { series: [{ name: 'Example Saga', sequence: '2.5' }], tags: ['favorite', 'to-read'] },
        absMetadata: { titleIgnorePrefix: 'Example Book', authors: ['Alice Author', 'Bob Writer'], explicit: true, chapters: [{ title: 'Opening' }, { title: 'Middle' }] }
      }[source]!
    )
    expect(result.coverPath).toBe(join(dir, 'cover.png'))
  })

  test.each([
    ['the default', undefined],
    ['three sources', ['absMetadata', 'opfFile', 'folderStructure']],
    ['reversed', [...DEFAULT].reverse()],
    ['none', []]
  ])('precedence: %s', async (_name, precedence) => {
    const input = await scanInput(ALL_FILES)
    await bookBoth(input, precedence, { audioFiles: [audioFile(TAGS)] })
    await bookBoth(input, precedence)
  })

  test('no files, and no folder metadata but a title', async () => {
    const { result } = await bookBoth(await scanInput({}, { title: 'Only' }), undefined)
    expect(result).toMatchObject({ title: 'Only', coverPath: undefined, description: undefined, authors: [] })
  })

  test('cover: the first image when none is named cover', async () => {
    expect((await bookBoth(await scanInput({ 'b.jpg': '1', 'my cover.jpg': '2' }), undefined)).result.coverPath).toBe(join(dir, 'b.jpg'))
  })

  test('ebook metadata is used when there are no audio files; empty values leave what was there', async () => {
    const epub: EbookScanData = {
      path: '/x/b.epub',
      ebookFormat: 'epub',
      metadata: { title: 'Epub', subtitle: null, authors: ['Epub Author'], narrators: [], publishedYear: '2005', publisher: null, isbn: '1', asin: null, description: 'Epub <b>text</b>', genres: ['G'], language: 'en', series: [], tags: [] }
    }
    const comic: EbookScanData = { path: '/x/b.cbz', ebookFormat: 'cbz', metadata: { title: null, series: [{ name: 'Comic', sequence: null }], description: 'Comic' } }
    const input = await scanInput({})
    expect((await bookBoth(input, undefined, { ebook: epub })).result).toMatchObject({ title: 'Epub', subtitle: 'Folder Subtitle', narrators: ['Folder Narrator'], authors: ['Epub Author'] })
    expect((await bookBoth(input, undefined, { ebook: comic })).result).toMatchObject({ title: 'The Folder Title', series: [{ name: 'Comic', sequence: null }] })
    expect((await bookBoth(input, undefined, { ebook: { ...comic, metadata: null } })).result.title).toBe('The Folder Title')
    expect((await bookBoth(input, undefined, { ebook: epub, audioFiles: [audioFile(TAGS)] })).result.title).toBe('Tag Title')
  })

  test('repeated authors and series from any source are dropped', async () => {
    const nfo = 'Author: Same, Same , Other\nSeries Name: S'
    expect((await bookBoth(await scanInput({ 'a.nfo': nfo }), undefined)).result.authors).toEqual(['Same', 'Other'])
    const json = JSON.stringify({ series: ['S #1', 'S #2', 'T'] })
    expect((await bookBoth(await scanInput({ 'metadata.json': json }), undefined)).result.series).toEqual([{ name: 'S', sequence: '1' }, { name: 'T', sequence: null }])
  })

  test('metadata.json: null and empty lists, and which of them replace earlier values', async () => {
    const json = JSON.stringify({ title: '', subtitle: null, authors: [], narrators: [], genres: [], tags: [], series: [], chapters: [], abridged: false, publishedDate: '2001-01-01' })
    const { result } = await bookBoth(await scanInput({ 'metadata.json': json, 'b.nfo': '@book.nfo' }), undefined)
    expect(result).toMatchObject({ title: '', narrators: [], series: [], authors: ['Alice Author', 'Bob Writer'], tags: ['favorite', 'to-read'], abridged: false })
  })

  test('metadata.json of an existing item: from the metadata folder when the item folder has none', async () => {
    const input = await scanInput({})
    expect((await bookBoth(input, undefined, { id: ITEM_ID })).result.title).toBe('The Folder Title')
    mkdirSync(join(metadataPath, 'items', ITEM_ID), { recursive: true })
    writeFileSync(join(metadataPath, 'items', ITEM_ID, 'metadata.json'), JSON.stringify({ title: 'Stored' }))
    expect((await bookBoth(input, undefined, { id: ITEM_ID })).result.title).toBe('Stored')
    expect((await bookBoth(input, undefined)).result.title).toBe('The Folder Title')
    expect((await bookBoth(await scanInput({ 'metadata.json': '{"title":"In folder"}' }), undefined, { id: ITEM_ID })).result.title).toBe('In folder')
    // An empty file counts as none.
    expect((await bookBoth(await scanInput({ 'metadata.json': '' }), undefined, { id: ITEM_ID })).result.title).toBe('Stored')
  })
})

// Difference (porting/scanner.md, upstream #4731): legacy reads every nfo file as UTF-8.
describe('nfo file encodings', () => {
  const read = async (bytes: Buffer) => {
    const input = await scanInput({ 'b.nfo': '' })
    writeFileSync(join(dir, 'b.nfo'), bytes)
    return (await logged((log) => getBookMetadataFromScanData(sc, [], null, new LibraryItemScanData(input), log, { metadataPrecedence: ['nfoFile'] }))).result
  }
  const TEXT = 'Title: Caf\u00e9\nAuthor: J\u00f6rg M\u00fcller\nPublisher: '

  test('not valid UTF-8: windows-1252, which holds ISO-8859-1', async () => {
    // 0x93, 0x94 and 0x80 are the windows-1252 quotes and euro sign.
    const bytes = Buffer.concat([Buffer.from(TEXT, 'latin1'), Buffer.from([0x93, 0x80, 0x94])])
    expect(await read(bytes)).toMatchObject({ title: 'Caf\u00e9', authors: ['J\u00f6rg M\u00fcller'], publisher: '\u201c\u20ac\u201d' })
  })

  test('UTF-8 stays UTF-8, with or without a byte order mark', async () => {
    const expected = { title: 'Caf\u00e9', authors: ['J\u00f6rg M\u00fcller'], publisher: '\u65e5\u672c' }
    expect(await read(Buffer.from(`${TEXT}\u65e5\u672c`))).toMatchObject(expected)
    expect(await read(Buffer.from(`\ufeff${TEXT}\u65e5\u672c`))).toMatchObject(expected)
  })
})

describe('files that cannot be used: logged, the other sources still count', () => {
  test('malformed', async () => {
    const { result, lines } = await bookBoth(await scanInput({ 'metadata.json': '@metadata-bad.json', 'b.opf': '@book-no-title.opf', 'b.nfo': '@book-html.nfo', 'reader.txt': '\n', 'desc.txt': ' ' }), undefined)
    expect(result).toMatchObject({ title: 'HTML Book', authors: ['Carol Creator'], narrators: ['Ned Narrator'] })
    expect(lines.map((line) => line[1])).toEqual(['[abmetadataGenerator] Invalid metadata.json JSON'])
    expect((await bookBoth(await scanInput({ 'b.opf': 'not xml' }), ['folderStructure', 'opfFile'])).result.title).toBe('The Folder Title')
  })

  test('deleted since the folder was listed', async () => {
    const input = await scanInput({ 'metadata.json': '{}', 'b.opf': 'x', 'b.nfo': 'x', 'reader.txt': 'x', 'desc.txt': 'x' })
    for (const lf of input.libraryFiles) lf.metadata.path += '.gone'
    const { result, lines } = await bookBoth(input, undefined)
    expect(result.title).toBe('The Folder Title')
    expect(lines).toHaveLength(5)
  })
})

// The React client renders descriptions as HTML.
describe('description: sanitized whatever source it comes from', () => {
  const HTML = '<img src=x onerror=alert(1)><a href="javascript:x">l</a><b>ok</b>'
  const CLEAN = '<a>l</a><b>ok</b>'
  const xml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  const opf = (text: string) => `<package><metadata><dc:title>T</dc:title><dc:description>${text}</dc:description></metadata></package>`

  test('expected text is legacy sanitize output', () => {
    expect(legacySanitizer.sanitize(HTML)).toBe(CLEAN)
  })

  test.each<[string, Record<string, string>, Extra, string]>([
    ['desc.txt', { 'desc.txt': HTML }, {}, CLEAN],
    ['metadata.json', { 'metadata.json': JSON.stringify({ description: HTML }) }, {}, CLEAN],
    ['nfo', { 'b.nfo': `Title: T\nBook Description\n====\n${HTML}` }, {}, CLEAN],
    ['opf (only text is kept)', { 'b.opf': opf(xml(HTML)) }, {}, 'lok'],
    ['opf, tags the text-only step decodes', { 'b.opf': opf(HTML.replaceAll('<', '&amp;#60;')) }, {}, CLEAN],
    ['audio description tag', {}, { audioFiles: [audioFile({ tagDescription: HTML })] }, CLEAN],
    ['audio comment tag', {}, { audioFiles: [audioFile({ tagComment: HTML })] }, CLEAN],
    ['comic summary', {}, { ebook: { path: '/x/b.cbz', ebookFormat: 'cbz', metadata: { title: null, series: [], description: HTML } } }, CLEAN]
  ])('%s', async (_name, files, extra, expected) => {
    expect((await bookBoth(await scanInput(files), undefined, extra)).result.description).toBe(expected)
  })
})

describe('metadata precedence from the library settings', () => {
  test('an unknown source is logged and skipped', async () => {
    const { result, scanLog } = await bookBoth(await scanInput({}), ['nope', 'folderStructure'])
    expect(result.title).toBe('The Folder Title')
    expect(scanLog).toContainEqual([4, 'Invalid metadata source "nope"'])
  })

  // Fix (porting/scanner.md): legacy calls any member of its handler object.
  test.each(['constructor', '__proto__', 'bookMetadata', 'toString', 'hasOwnProperty'])('%s is no source', async (name) => {
    const data = new LibraryItemScanData(await scanInput({}))
    const { result, scanLog } = await logged((log) => getBookMetadataFromScanData(sc, [], null, data, log, { metadataPrecedence: [name, 'folderStructure'] }))
    expect(result.title).toBe('The Folder Title')
    expect(scanLog).toContainEqual([4, `Invalid metadata source "${name}"`])
  })
})

describe('oracle: scanPodcastMetadataFile', () => {
  const metadata = () => ({ title: 'Folder', tags: ['old'], genres: ['old'], feedURL: undefined, explicit: undefined }) as unknown as PodcastScanMetadata
  async function podcastBoth(input: LibraryItemScanDataInput, id: string | null = null) {
    const run = (scan: (log: ScanLog, target: PodcastScanMetadata) => Promise<void>) =>
      logged(async (log) => {
        const target = metadata()
        await scan(log, target)
        return target
      })
    const port = await run((log, target) => scanPodcastMetadataFile(log, new LibraryItemScanData(structuredClone(input)), target, id, metadataPath))
    const old = await run((log, target) => legacyAbsFile.scanPodcastMetadataFile(log, legacyData(input), target, id))
    expect(port).toEqual(old)
    expect(JSON.stringify(port.result)).toBe(JSON.stringify(old.result))
    return port.result
  }

  test('from the item folder, the metadata folder, or neither', async () => {
    const podcast = (files: Record<string, string>) => scanInput(files, { title: 'Folder' }, 'podcast')
    expect(await podcastBoth(await podcast({ 'metadata.json': '@metadata.json' }))).toMatchObject({ title: 'The Example Book', author: 'Podcast Host', itunesId: '12345', explicit: true })
    // Only empty tags leave the earlier value.
    expect(await podcastBoth(await podcast({ 'metadata.json': '{"tags":[],"genres":[]}' }))).toMatchObject({ tags: ['old'], genres: [] })
    expect(await podcastBoth(await podcast({ 'metadata.json': '@metadata-bad.json' }))).toMatchObject({ title: 'Folder' })
    dir = mkdtempSync(join(root, 'podcast-'))
    expect(await podcastBoth(await podcast({}))).toMatchObject({ title: 'Folder' })
    const id = '22222222-2222-4222-8222-222222222222'
    mkdirSync(join(metadataPath, 'items', id), { recursive: true })
    writeFileSync(join(metadataPath, 'items', id, 'metadata.json'), '{"title":"Stored"}')
    expect(await podcastBoth(await podcast({}), id)).toMatchObject({ title: 'Stored' })
  })
})
