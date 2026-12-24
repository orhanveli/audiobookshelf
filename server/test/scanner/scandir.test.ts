import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, join } from 'node:path'
import type { LibraryFileObject } from '../../src/db/json-types'
import { recurseFiles, type FilePathItem } from '../../src/scanner/file-utils'
import { buildLibraryFile, checkFilepathIsAudioFile, getDataFromMediaDir, groupFileItemsIntoLibraryItemDirs } from '../../src/scanner/scandir'
import { silenceConsole } from './log-lines'

// @ts-expect-error legacy CommonJS, no types
const legacy = (await import('../../../legacy/server/utils/scandir')).default as {
  checkFilepathIsAudioFile(path: string): boolean
  groupFileItemsIntoLibraryItemDirs(mediaType: string, items: FilePathItem[], audiobooksOnly: boolean, includeNonMediaFiles?: boolean): Record<string, string[]>
  buildLibraryFile(path: string, files: string[]): Promise<Array<{ toJSON(): LibraryFileObject }>>
  getDataFromMediaDir(mediaType: string, folderPath: string, relPath: string): ReturnType<typeof getDataFromMediaDir>
}
const legacyGlobal = globalThis as unknown as { ServerSettings?: { scannerParseSubtitle: boolean } }

silenceConsole()

const toItem = (path: string): FilePathItem => ({
  name: basename(path),
  path,
  reldirpath: dirname(path) === '.' ? '' : dirname(path),
  fullpath: `/lib/${path}`,
  extension: extname(path).toLowerCase(),
  deep: path.split('/').length - 1
})

describe('legacy scandir.test.js', () => {
  test('should properly group files into potential book library items', () => {
    const filePaths = [
      'randomfile.txt', // Should be ignored because it's not a book media file
      'Book1.m4b', // Root single file audiobook
      'Book2/audiofile.m4b',
      'Book2/disk 001/audiofile.m4b',
      'Book2/disk 002/audiofile.m4b',
      'Author/Book3/audiofile.mp3',
      'Author/Book3/Disc 1/audiofile.mp3',
      'Author/Book3/Disc 2/audiofile.mp3',
      'Author/Series/Book4/cover.jpg',
      'Author/Series/Book4/CD1/audiofile.mp3',
      'Author/Series/Book4/CD2/audiofile.mp3',
      'Author/Series2/Book5/deeply/nested/cd 01/audiofile.mp3',
      'Author/Series2/Book5/deeply/nested/cd 02/audiofile.mp3',
      'Author/Series2/Book5/randomfile.js' // Should be ignored because it's not a book media file
    ]
    expect(groupFileItemsIntoLibraryItemDirs('book', filePaths.map(toItem), false)).toEqual({
      'Book1.m4b': 'Book1.m4b',
      Book2: ['audiofile.m4b', 'disk 001/audiofile.m4b', 'disk 002/audiofile.m4b'],
      'Author/Book3': ['audiofile.mp3', 'Disc 1/audiofile.mp3', 'Disc 2/audiofile.mp3'],
      'Author/Series/Book4': ['CD1/audiofile.mp3', 'CD2/audiofile.mp3', 'cover.jpg'],
      'Author/Series2/Book5/deeply/nested': ['cd 01/audiofile.mp3', 'cd 02/audiofile.mp3']
    } as unknown as Record<string, string[]>)
  })
})

describe('oracle: groupFileItemsIntoLibraryItemDirs', () => {
  const items = ['Root.m4b', 'Root.epub', 'notes.txt', 'Ebooks/book.epub', 'Ebooks/book.pdf', 'Only Text/desc.txt', 'Only Cover/cover.jpg', 'A/B/01.mp3', 'A/B/CD2/02.mp3', 'A/B/extra/deep/x.opf', 'A/B/readme', 'A/cover.png', 'A/C/dis 1/1.mp3', 'A/D/disk 1234/1.mp3', 'Pod/ep.MP3'].map(toItem)
  for (const mediaType of ['book', 'podcast'] as const) {
    for (const audiobooksOnly of [false, true]) {
      for (const includeNonMedia of [false, true]) {
        test(`${mediaType}, audiobooksOnly ${audiobooksOnly}, includeNonMediaFiles ${includeNonMedia}`, () => {
          const port = groupFileItemsIntoLibraryItemDirs(mediaType, items, audiobooksOnly, includeNonMedia)
          expect(JSON.stringify(port)).toBe(JSON.stringify(legacy.groupFileItemsIntoLibraryItemDirs(mediaType, items, audiobooksOnly, includeNonMedia)))
        })
      }
    }
  }
})

// Security fix (porting/scanner.md): legacy finds the member every object inherits and throws, which stops its process on a watcher batch.
test.each(['constructor', 'toString', 'valueOf', '__proto__'])('a folder named %s is grouped like any other', (name) => {
  const media = [`${name}/a.mp3`, `${name}/b.mp3`, `Author/${name}/a.mp3`, `${name}2/CD1/a.mp3`].map(toItem)
  expect(() => legacy.groupFileItemsIntoLibraryItemDirs('book', media, false)).toThrow(TypeError)
  expect(Object.entries(groupFileItemsIntoLibraryItemDirs('book', [...media, toItem(`${name}/cover.jpg`)], false))).toEqual([
    [name, ['a.mp3', 'b.mp3', 'cover.jpg']],
    [`Author/${name}`, ['a.mp3']],
    [`${name}2`, ['CD1/a.mp3']]
  ])
  // Without a media file there is no group to join.
  expect(Object.keys(groupFileItemsIntoLibraryItemDirs('book', [toItem(`${name}/cover.jpg`)], false))).toEqual([])
})

// Security fix (porting/scanner.md): a watcher batch can hold a deleted root file and a new folder of the same name.
describe('a root file and a folder of the same name', () => {
  const group = (paths: string[]) => Object.entries(groupFileItemsIntoLibraryItemDirs('book', paths.map(toItem), false))

  test('the root file first: legacy throws, here the folder is the item', () => {
    const paths = ['X.m4b', 'X.m4b/a.mp3', 'X.m4b/b.mp3', 'X.m4b/cover.jpg']
    expect(() => legacy.groupFileItemsIntoLibraryItemDirs('book', paths.map(toItem), false)).toThrow(TypeError)
    expect(group(paths)).toEqual([['X.m4b', ['a.mp3', 'b.mp3', 'cover.jpg']]])
  })

  test('the folder first: legacy throws, here the folder is the item', () => {
    const paths = ['X.m4b/a.mp3', 'X.m4b', 'X.m4b/b.mp3', 'X.m4b/cover.jpg']
    expect(() => legacy.groupFileItemsIntoLibraryItemDirs('book', paths.map(toItem), false)).toThrow(TypeError)
    expect(group(paths)).toEqual([['X.m4b', ['a.mp3', 'b.mp3', 'cover.jpg']]])
  })

  test('a CD folder inside it', () => {
    expect(group(['X.m4b', 'X.m4b/CD1/a.mp3'])).toEqual([['X.m4b', ['CD1/a.mp3']]])
  })

  test('a folder that is not an item itself does not take the root file away', () => {
    const items: unknown = [['X.m4b', 'X.m4b'], ['X.m4b/Book', ['a.mp3']]]
    expect(group(['X.m4b', 'X.m4b/Book/a.mp3', 'X.m4b/cover.jpg'])).toEqual(items as ReturnType<typeof group>)
  })
})

describe('oracle: getDataFromMediaDir', () => {
  const relPaths = [
    'Title',
    'Author/Title - Subtitle - More',
    'Smith, John & Doe, Jane/Series/Book 2 - Title - Subtitle',
    'Library/Author/Series/1980 - Vol. 3 Title Here - Subtitle {Narrator One, Narrator Two}',
    'A/S/Title - Subtitle - Vol 12',
    'A/S/100 - Book Title',
    'A/S/101 Dalmations',
    'A/S/101. Dalmations',
    'A/S/0.5 - Book Title',
    'A/S/Volume 12',
    'A/S/(1999) - Title [B0015T963C]',
    'A/[B0015T963C] Title {N}',
    'A/S/',
    ''
  ]
  for (const parseSubtitle of [false, true]) {
    test.each(relPaths)(`%p, parseSubtitle ${parseSubtitle}`, (relPath) => {
      legacyGlobal.ServerSettings = { scannerParseSubtitle: parseSubtitle }
      try {
        for (const mediaType of ['book', 'podcast'] as const) {
          expect(JSON.stringify(getDataFromMediaDir(mediaType, '/lib', relPath, parseSubtitle))).toBe(JSON.stringify(legacy.getDataFromMediaDir(mediaType, '/lib', relPath)))
        }
      } finally {
        delete legacyGlobal.ServerSettings
      }
    })
  }
})

test.each(['a.mp3', 'a.M4B', 'dir.mp3/a', 'a.epub', 'mp3', '.mp3', ''])('oracle: checkFilepathIsAudioFile(%p)', (path) => {
  expect(checkFilepathIsAudioFile(path)).toBe(legacy.checkFilepathIsAudioFile(path))
})

describe('oracle: a folder on disk', () => {
  let root: string
  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'abs-scandir-')))
    for (const file of ['Book A/10.mp3', 'Book A/2.mp3', 'Book A/01.mp3', 'Book A/cover.jpg', 'Book A/metadata.opf', 'Book A/CD1/a.mp3', '.hidden/x.mp3', '@eaDir/y.mp3', 'Single.m4b']) {
      mkdirSync(dirname(join(root, file)), { recursive: true })
      writeFileSync(join(root, file), file)
    }
  })
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  test('files found, grouped and built equal legacy, inodes and order included', async () => {
    const groups = groupFileItemsIntoLibraryItemDirs('book', (await recurseFiles(root)).files, false)
    expect(groups).toEqual({ 'Single.m4b': 'Single.m4b', 'Book A': ['01.mp3', '10.mp3', '2.mp3', 'CD1/a.mp3', 'cover.jpg', 'metadata.opf'] } as unknown as Record<string, string[]>)
    const files = [...groups['Book A']!, 'missing.mp3']
    const withoutTimes = (list: LibraryFileObject[]) => JSON.stringify(list.map((lf) => ({ ...lf, addedAt: 0, updatedAt: 0 })))
    const port = await buildLibraryFile(join(root, 'Book A'), files)
    expect(withoutTimes(port)).toBe(withoutTimes((await legacy.buildLibraryFile(join(root, 'Book A'), files)).map((lf) => lf.toJSON())))
    expect(port[0]!.ino).toMatch(/^\d+$/)
  })
})
