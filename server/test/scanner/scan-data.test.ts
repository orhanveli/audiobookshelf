import { Database } from 'bun:sqlite'
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test'
import { mkdirSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import type { AudioFileObject, EBookFileObject, LibraryFileObject } from '../../src/db/json-types'
import { libraryItems, type LibraryItemRow } from '../../src/db/schema'
import { getFileTimestampsWithIno } from '../../src/scanner/file-utils'
import { LibraryItemScanData, type LibraryItemScanDataInput } from '../../src/scanner/library-item-scan-data'
import { buildLibraryFile, type FilenameMetadata } from '../../src/scanner/scandir'
import type { ScanLog } from '../../src/scanner/scan-log'
import { SERVER_VERSION } from '../../src/version'
import { FIXTURE_DB } from '../auth/helpers'
import { legacyInstance } from './legacy-models'
import { silenceConsole } from './log-lines'

type LegacyScanData = Omit<LibraryItemScanData, 'checkLibraryItemData' | 'libraryItemObject'> & {
  libraryItemObject: Record<string, unknown>
  checkLibraryItemData(existing: unknown, log: unknown): Promise<boolean>
}
// @ts-expect-error legacy CommonJS, no types
const LegacyScanDataClass = (await import('../../../legacy/server/scanner/LibraryItemScanData')).default as new (data: unknown) => LegacyScanData
// @ts-expect-error legacy CommonJS, no types
const LegacyLibraryFile = (await import('../../../legacy/server/objects/files/LibraryFile')).default as new (file: unknown) => LibraryFileObject

silenceConsole()

const NOW = new Date('2026-05-06T07:08:09.123Z')
let root: string
let itemPath: string
let row: LibraryItemRow
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'abs-scan-data-'))
  itemPath = join(root, 'Book 1')
  mkdirSync(itemPath)
  for (const name of ['01.mp3', '02.mp3', 'cover.jpg', 'book.epub', 'desc.txt', 'metadata.json', 'info.OPF', 'info.nfo']) writeFileSync(join(itemPath, name), name)
  const sqlite = new Database(FIXTURE_DB, { readonly: true })
  row = drizzle(sqlite).select().from(libraryItems).all().find((item) => item.title === 'Book 1')!
  sqlite.close()
  // The fixture item as it is after a scan of this folder.
  const stats = await statsOf(itemPath)
  Object.assign(row, { ino: stats.ino, path: itemPath, relPath: 'Book 1', mtime: new Date(stats.mtimeMs), ctime: new Date(stats.ctimeMs), birthtime: new Date(stats.birthtimeMs) })
  row.libraryFiles = await buildLibraryFile(itemPath, ['01.mp3', '02.mp3', 'cover.jpg'])
  row.size = row.libraryFiles.reduce((size, lf) => size + lf.metadata.size, 0)
  row.lastScanVersion = '2.0.0'
  setSystemTime(NOW)
})
afterEach(() => {
  setSystemTime()
  rmSync(root, { recursive: true, force: true })
})

async function statsOf(path: string) {
  const stats = await getFileTimestampsWithIno(path)
  if (!stats) throw new Error(`no stats for ${path}`)
  return stats
}

async function scanInput(files: string[], overrides: Partial<LibraryItemScanDataInput> = {}): Promise<LibraryItemScanDataInput> {
  const { ino, mtimeMs, ctimeMs, birthtimeMs } = await statsOf(itemPath)
  const libraryFiles = await buildLibraryFile(itemPath, files)
  return { libraryFolderId: row.libraryFolderId!, libraryId: row.libraryId!, mediaType: 'book', ino, mtimeMs, ctimeMs, birthtimeMs, path: itemPath, relPath: 'Book 1', isFile: false, mediaMetadata: { title: 'Book 1' }, libraryFiles, ...overrides }
}

const legacyData = (input: LibraryItemScanDataInput) => new LegacyScanDataClass({ ...structuredClone(input), libraryFiles: input.libraryFiles.map((lf) => new LegacyLibraryFile(structuredClone(lf))) })

function recordingLog() {
  const lines: unknown[][] = []
  const log: ScanLog = { verbose: false, authorsRemovedFromBooks: [], authorsNumBooksChangedIds: new Set(), seriesRemovedFromBooks: [], addLog: (...args) => void lines.push(args) }
  return { log, lines }
}

const GETTERS = [
  ...['audio', 'image', 'ebook'].flatMap((type) => ['', 'Added', 'Removed', 'Modified'].map((kind) => `${type}LibraryFiles${kind}`)),
  ...['descTxt', 'readerTxt', 'metadataAbs', 'metadataJson', 'metadataOpf', 'metadataNfo'].map((name) => `${name}LibraryFile`),
  ...['hasChanges', 'hasPathChange', 'hasLibraryFileChanges', 'hasAudioFileChanges', 'libraryFilesAdded', 'libraryFilesRemoved', 'libraryFilesModified', 'libraryFiles']
]
const state = (data: object) => JSON.parse(JSON.stringify(Object.fromEntries(GETTERS.map((key) => [key, (data as Record<string, unknown>)[key]]))))

/** Checks `existing` against the same scan with legacy (a Sequelize instance of the row) and the port; expects the same answer, data, row and logs. */
async function checkBoth(input: LibraryItemScanDataInput, existing: LibraryItemRow = row) {
  const legacyRow = legacyInstance('libraryItem', existing)
  let saves = 0
  legacyRow.save = async () => void saves++
  const legacy = legacyData(input)
  const legacyLog = recordingLog()
  const legacyResult = await legacy.checkLibraryItemData(legacyRow, legacyLog.log)

  const data = new LibraryItemScanData(structuredClone(input))
  const { log, lines } = recordingLog()
  const result = await data.checkLibraryItemData(existing, log)

  expect(result).toBe(legacyResult)
  expect(saves).toBe(legacyResult ? 1 : 0)
  expect(state(data)).toEqual(state(legacy))
  // `lastScanVersion` is each server's own version.
  if (result) legacyRow.lastScanVersion = SERVER_VERSION
  expect(JSON.stringify(existing)).toBe(JSON.stringify(legacyRow.toJSON()))
  expect(lines).toEqual(legacyLog.lines)
  return { result, data, lines }
}

describe('oracle: checkLibraryItemData', () => {
  test('nothing changed: false, row untouched', async () => {
    const before = structuredClone(row)
    expect((await checkBoth(await scanInput(['01.mp3', '02.mp3', 'cover.jpg']))).result).toBe(false)
    expect(row).toEqual(before)
  })

  test('02.mp3 renamed and 01.mp3 touched: both modified, matched by inode and path', async () => {
    renameSync(join(itemPath, '02.mp3'), join(itemPath, '03.mp3'))
    utimesSync(join(itemPath, '01.mp3'), NOW, NOW)
    const { data } = await checkBoth(await scanInput(['01.mp3', '03.mp3', 'cover.jpg']))
    expect(data.libraryFilesModified.map(({ old, new: now }) => [old.metadata.filename, now.metadata.filename])).toEqual([['01.mp3', '01.mp3'], ['02.mp3', '03.mp3']])
    expect([data.libraryFilesAdded, data.libraryFilesRemoved]).toEqual([[], []])
    expect(row.lastScan).toEqual(NOW)
    expect(row.lastScanVersion).toBe(SERVER_VERSION)
  })

  test('files removed and added: a new ebook is supplementary, size summed again', async () => {
    const { data } = await checkBoth(await scanInput(['01.mp3', 'book.epub', 'desc.txt', 'metadata.json', 'info.OPF', 'info.nfo']))
    expect(data.libraryFilesRemoved.map((lf) => lf.metadata.filename)).toEqual(['02.mp3', 'cover.jpg'])
    expect(row.libraryFiles!.map((lf) => [lf.metadata.filename, lf.isSupplementary])).toEqual([['01.mp3', null], ['book.epub', true], ['desc.txt', null], ['metadata.json', null], ['info.OPF', null], ['info.nfo', null]])
    // The row has its own copies: a later change of the scan data does not reach it.
    data.libraryFilesAdded[0]!.metadata.size = -1
    expect(row.libraryFiles!.some((lf) => lf.metadata.size === -1)).toBe(false)
  })

  test('moved item, other times, was missing, no files left', async () => {
    row.isMissing = true
    const { data } = await checkBoth(await scanInput([], { libraryFolderId: 'other', ino: '1', path: '/new/Book', relPath: 'New/Book', isFile: true, mtimeMs: 1, ctimeMs: 2, birthtimeMs: 3 }))
    expect(data.hasPathChange).toBe(true)
    expect(row).toMatchObject({ path: '/new/Book', isMissing: false, size: 0, libraryFiles: [], ctime: new Date(2) })
  })

  test('a row without times, whose file entries lack newer keys', async () => {
    Object.assign(row, { mtime: null, ctime: null, birthtime: null, lastScan: null, lastScanVersion: null, size: 0 })
    for (const lf of row.libraryFiles!) {
      delete (lf.metadata as Partial<typeof lf.metadata>).birthtimeMs
      delete lf.fileType
    }
    await checkBoth(await scanInput(['01.mp3', '02.mp3', 'cover.jpg']))
  })
})

test('oracle: libraryItemObject, dates as Date for the row', async () => {
  const input = await scanInput(['01.mp3', 'cover.jpg', 'missing.mp3'])
  const { mtime, ctime, birthtime, lastScan, ...rest } = new LibraryItemScanData(input).libraryItemObject
  const legacy = legacyData(input).libraryItemObject
  expect(rest.lastScanVersion).toBe(SERVER_VERSION)
  expect(JSON.parse(JSON.stringify({ ...rest, mtime: mtime.valueOf(), ctime: ctime.valueOf(), birthtime: birthtime.valueOf(), lastScan: lastScan.valueOf() }))).toEqual(JSON.parse(JSON.stringify({ ...legacy, lastScanVersion: SERVER_VERSION })))
})

test('oracle: checkAudioFileRemoved and checkEbookFileRemoved, by path then inode', async () => {
  row.libraryFiles = await buildLibraryFile(itemPath, ['01.mp3', '02.mp3', 'book.epub'])
  const input = await scanInput(['02.mp3', 'cover.jpg'])
  const { data } = await checkBoth(input, structuredClone(row))
  const withEbook = await scanInput(['book.epub'])
  const none = legacyData(input)
  await none.checkLibraryItemData(Object.assign(legacyInstance('libraryItem', row), { save: async () => {} }), recordingLog().log)
  const file = (index: number, change: object = {}) => ({ ino: row.libraryFiles![index]!.ino, metadata: { ...row.libraryFiles![index]!.metadata, ...change } })
  for (const candidate of [file(0), file(1), file(0, { path: '/x' }), file(1, { path: '/x' }), { ...file(0), ino: 'x' }]) {
    expect(data.checkAudioFileRemoved(candidate as AudioFileObject)).toBe(none.checkAudioFileRemoved(candidate as AudioFileObject))
  }
  expect(data.checkAudioFileRemoved(file(0) as AudioFileObject)).toBe(true)
  for (const candidate of [file(2), file(2, { path: '/x' }), { ...file(2, { path: '/x' }), ino: 'x' }] as EBookFileObject[]) {
    expect(data.checkEbookFileRemoved(candidate)).toBe(none.checkEbookFileRemoved(candidate))
    expect(new LibraryItemScanData(withEbook).checkEbookFileRemoved(candidate)).toBe(legacyData(withEbook).checkEbookFileRemoved(candidate))
  }
})

test.each<FilenameMetadata>([
  { title: 'T', subtitle: null, asin: null, authors: [], narrators: [], seriesName: null, seriesSequence: null, publishedYear: null },
  { title: 'T', subtitle: 'S', asin: 'B0015T963C', authors: ['A'], narrators: ['N'], seriesName: 'Series', seriesSequence: null, publishedYear: '1999' },
  { title: '', subtitle: null, asin: null, authors: ['A', 'B'], narrators: [], seriesName: 'Series', seriesSequence: '2', publishedYear: null }
])('oracle: setBookMetadataFromFilenames %#', async (mediaMetadata) => {
  const input = await scanInput([], { mediaMetadata })
  const base = { title: 'old', subtitle: 'old', authors: ['old'], narrators: ['old'], series: [] }
  const port: Parameters<LibraryItemScanData['setBookMetadataFromFilenames']>[0] = structuredClone(base)
  const legacy = structuredClone(base)
  new LibraryItemScanData(input).setBookMetadataFromFilenames(port)
  legacyData(input).setBookMetadataFromFilenames(legacy)
  expect(JSON.stringify(port)).toBe(JSON.stringify(legacy))
})

// Upstream #4415: legacy keeps two entries for the one file, and nothing ever merges them.
describe('one entry for each file (not as legacy)', () => {
  const names = () => row.libraryFiles!.map((lf) => lf.metadata.filename)
  const check = async (files: string[]) => {
    const data = new LibraryItemScanData(await scanInput(files))
    return { data, changed: await data.checkLibraryItemData(row, recordingLog().log) }
  }

  test('a file moved over another one: the entry at that path takes its inode, the other goes', async () => {
    const [moved] = row.libraryFiles!
    renameSync(join(itemPath, '01.mp3'), join(itemPath, '02.mp3'))
    const { data } = await check(['02.mp3', 'cover.jpg'])
    expect(names()).toEqual(['02.mp3', 'cover.jpg'])
    expect(row.libraryFiles![0]!.ino).toBe(moved!.ino)
    expect(row.size).toBe(row.libraryFiles!.reduce((size, lf) => size + lf.metadata.size, 0))
    expect(data.libraryFilesModified.map((file) => file.old.metadata.filename)).toEqual(['02.mp3'])
    // Not listed as removed: a podcast episode would lose its progress, although its inode is still there.
    expect([data.libraryFilesRemoved, data.libraryFilesMerged.map((lf) => lf.metadata.filename)]).toEqual([[], ['01.mp3']])
  })

  test('entries stored twice are merged, and the item counts as changed', async () => {
    row.libraryFiles!.push(structuredClone(row.libraryFiles![0]!))
    const { data, changed } = await check(['01.mp3', '02.mp3', 'cover.jpg'])
    expect(changed).toBe(true)
    expect(names()).toEqual(['01.mp3', '02.mp3', 'cover.jpg'])
    expect(data.hasLibraryFileChanges).toBe(1)
  })
})

describe('matchAudioFiles, hasStaleAudioFiles and checkAudioFileRemoved with old inodes (upstream #5568)', () => {
  const audio = (index: number, change: { ino?: string; path?: string } = {}) => {
    const { ino, metadata } = row.libraryFiles![index]!
    return { ino: change.ino ?? ino, metadata: { ...metadata, path: change.path ?? metadata.path } } as AudioFileObject
  }
  const matched = (data: LibraryItemScanData, files: AudioFileObject[]) => data.matchAudioFiles(files).map((lf) => lf?.metadata.filename)

  test('by path before inode; a file another entry has by path is not matched by inode', async () => {
    const [one, two] = [audio(0), audio(1)]
    const data = new LibraryItemScanData(await scanInput(['01.mp3', '02.mp3']))
    await data.checkLibraryItemData(row, recordingLog().log)
    expect(matched(data, [{ ...one, ino: two.ino }, two])).toEqual(['01.mp3', '02.mp3'])
    expect(matched(data, [audio(1, { path: '/gone' }), two])).toEqual([undefined, '02.mp3'])
    expect(matched(data, [audio(1, { path: '/gone' })])).toEqual(['02.mp3'])
    expect([[one, two], [{ ...one, ino: 'old' }, two], [one, one], [one, audio(1, { ino: 'x', path: '/gone' })]].map((files) => data.hasStaleAudioFiles(files))).toEqual([false, true, true, true])
  })

  test('a renamed file whose entry has an old inode is found through the path it had', async () => {
    const old = audio(1, { ino: 'old' })
    renameSync(join(itemPath, '02.mp3'), join(itemPath, '03.mp3'))
    const data = new LibraryItemScanData(await scanInput(['01.mp3', '03.mp3', 'cover.jpg']))
    await data.checkLibraryItemData(row, recordingLog().log)
    expect(matched(data, [old])).toEqual(['03.mp3'])
  })

  test('an entry whose file is there is not removed because its old inode was that of a removed file', async () => {
    const entry = audio(0, { ino: row.libraryFiles![1]!.ino })
    const data = new LibraryItemScanData(await scanInput(['01.mp3', 'cover.jpg']))
    await data.checkLibraryItemData(row, recordingLog().log)
    expect(data.libraryFilesRemoved.map((lf) => lf.metadata.filename)).toEqual(['02.mp3'])
    expect(data.checkAudioFileRemoved(entry)).toBe(false)
  })
})
