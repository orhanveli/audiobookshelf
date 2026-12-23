import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { PendingFileUpdate } from '../../src/ports'
import { getFilePathItemFromFileUpdate, getFileTimestampsWithIno, getIno, readTextFile, recurseFiles, type FilePathItem } from '../../src/scanner/file-utils'
import { silenceConsole, warningsOf } from './log-lines'

// @ts-expect-error legacy CommonJS, no types
const legacy = (await import('../../../legacy/server/utils/fileUtils')).default as {
  recurseFiles(path: string, relPathToReplace?: string | null): Promise<FilePathItem[]>
  getFileTimestampsWithIno: typeof getFileTimestampsWithIno
  getIno: typeof getIno
  readTextFile: typeof readTextFile
  getFilePathItemFromFileUpdate: typeof getFilePathItemFromFileUpdate
}

silenceConsole()

let root: string
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'abs-file-utils-')))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function write(...files: string[]): void {
  for (const file of files) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), file)
  }
}

/** Legacy's result and log lines are the port's. Legacy runs under Bun here, whose readdir does not sort: `readdir` is sorted for it, as Node's is. */
async function sameAsLegacy(path: string, relPathToReplace?: string): Promise<FilePathItem[]> {
  const fs = (await import('node:fs')).default
  const readdir = fs.readdir
  const sorted = spyOn(fs, 'readdir').mockImplementation(((dir: string, cb: (error: Error | null, files?: string[]) => void) =>
    readdir(dir, (error, files) => cb(error, files?.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))))) as unknown as typeof fs.readdir)
  let expected: Awaited<ReturnType<typeof warningsOf<FilePathItem[]>>>
  try {
    expected = await warningsOf(() => legacy.recurseFiles(path, relPathToReplace))
    expect(sorted).toHaveBeenCalled()
  } finally {
    sorted.mockRestore()
  }
  const port = await warningsOf(() => recurseFiles(path, relPathToReplace))
  expect(JSON.stringify(port.result)).toBe(JSON.stringify(expected.result))
  expect(port.lines).toEqual(expected.lines)
  return port.result
}

describe('recurseFiles', () => {
  test('legacy fileUtils.test.js: should return filtered file list', async () => {
    const contents: Record<string, string[]> = {
      '/test': ['file1.mp3', 'subfolder', 'ignoreme', 'ignoremenot.mp3', 'temp.mp3.tmp'],
      '/test/subfolder': ['file2.m4b'],
      '/test/ignoreme': ['.ignore', 'ignored.mp3']
    }
    const spies = [
      spyOn(fsPromises, 'readdir').mockImplementation((async (path: string) => [...contents[path]!]) as unknown as typeof fsPromises.readdir),
      spyOn(fsPromises, 'realpath').mockImplementation((async (path: string) => path.replace(/\/$/, '')) as unknown as typeof fsPromises.realpath),
      spyOn(fsPromises, 'stat').mockImplementation((async (path: string) => ({ isDirectory: () => path in contents })) as unknown as typeof fsPromises.stat)
    ]
    try {
      expect(await recurseFiles('/test')).toEqual([
        { name: 'file1.mp3', path: 'file1.mp3', reldirpath: '', fullpath: '/test/file1.mp3', extension: '.mp3', deep: 0 },
        { name: 'ignoremenot.mp3', path: 'ignoremenot.mp3', reldirpath: '', fullpath: '/test/ignoremenot.mp3', extension: '.mp3', deep: 0 },
        { name: 'file2.m4b', path: 'subfolder/file2.m4b', reldirpath: 'subfolder', fullpath: '/test/subfolder/file2.m4b', extension: '.m4b', deep: 1 }
      ])
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
  })

  test("oracle: names in byte order, a later folder's files first, ignored files and folders left out", async () => {
    write('Book A/10.mp3', 'Book A/2.mp3', 'Book A/01.mp3', 'Book A/cover.jpg', 'Book A/metadata.opf', 'Book A/é.mp3', 'Book A/Z.MP3', 'Book A/a.mp3', 'Book A/CD1/1.mp3', 'Book A/CD2/1.mp3')
    write('.hidden/x.mp3', '@eaDir/y.mp3', 'Single.m4b', 'partial.mp3.part', 'Skip/.ignore', 'Skip/in.mp3', 'Skip/Sub/in.mp3', 'Skipped/in.mp3', 'B/1.mp3')
    mkdirSync(join(root, 'Empty'))
    expect((await sameAsLegacy(root)).map((item) => item.path)).toEqual([
      'Single.m4b',
      'Skipped/in.mp3',
      ...['01.mp3', '10.mp3', '2.mp3', 'Z.MP3', 'a.mp3', 'cover.jpg', 'metadata.opf', 'é.mp3'].map((name) => `Book A/${name}`),
      'B/1.mp3',
      'Book A/CD2/1.mp3',
      'Book A/CD1/1.mp3'
    ])
  })

  test("the directory's own order does not matter", async () => {
    write('Book A/10.mp3', 'Book A/2.mp3', 'Book A/01.mp3', 'Book B/1.mp3')
    const expected = await recurseFiles(root)
    const readdir = fsPromises.readdir as (path: string) => Promise<string[]>
    const reversed = spyOn(fsPromises, 'readdir').mockImplementation((async (path: string) => (await readdir(path)).sort().reverse()) as unknown as typeof fsPromises.readdir)
    try {
      expect(await recurseFiles(root)).toEqual(expected)
      expect(reversed).toHaveBeenCalledTimes(3)
    } finally {
      reversed.mockRestore()
    }
    expect(expected.map((item) => item.path)).toEqual(['Book B/1.mp3', 'Book A/01.mp3', 'Book A/10.mp3', 'Book A/2.mp3'])
  })

  test('oracle: a .ignore file in the scanned folder itself does not ignore it', async () => {
    write('.ignore', 'a.mp3', 'B/b.mp3')
    expect((await sameAsLegacy(root)).map((item) => item.path)).toEqual(['a.mp3', 'B/b.mp3'])
  })

  test('oracle: relPathToReplace, with and without trailing slashes', async () => {
    write('Author/Book/1.mp3', 'Author/Book/CD1/2.mp3')
    for (const [path, base] of [['Author/Book', ''], ['Author/Book/', '/'], ['Author', '/Author']] as const) await sameAsLegacy(join(root, path), root + base)
  })

  test('oracle: symlinks (a file, a folder outside, a broken one is logged and skipped)', async () => {
    write('Lib/a.mp3', 'Other/b.mp3')
    symlinkSync(join(root, 'Lib/a.mp3'), join(root, 'Lib/link.mp3'))
    symlinkSync(join(root, 'Other'), join(root, 'Lib/Linked'))
    symlinkSync(join(root, 'nowhere'), join(root, 'Lib/broken.mp3'))
    expect((await sameAsLegacy(join(root, 'Lib'))).map((item) => item.name)).toEqual(['a.mp3', 'link.mp3', 'b.mp3'])
  })

  test('oracle: a folder reached through a symlink keeps the real path in `path` (porting/scanner.md)', async () => {
    write('Real/Book/1.mp3')
    symlinkSync(join(root, 'Real'), join(root, 'Link'))
    expect((await sameAsLegacy(join(root, 'Link')))[0]!.path).toBe(join(root, 'Real/Book/1.mp3'))
  })

  test('oracle: a missing folder is logged and answers []', async () => {
    expect(await sameAsLegacy(join(root, 'missing'))).toEqual([])
  })

  test.skipIf(process.getuid?.() === 0)('oracle: a subfolder that cannot be read is skipped', async () => {
    write('a.mp3', 'Closed/b.mp3')
    chmodSync(join(root, 'Closed'), 0)
    try {
      expect((await sameAsLegacy(root)).map((item) => item.path)).toEqual(['a.mp3'])
    } finally {
      chmodSync(join(root, 'Closed'), 0o755)
    }
  })
})

describe('oracle: single file helpers', () => {
  for (const name of ['file.txt', 'missing.txt']) {
    test(`getFileTimestampsWithIno, getIno and readTextFile on ${name}`, async () => {
      write('file.txt')
      const path = join(root, name)
      const run = (impl: Pick<typeof legacy, 'getFileTimestampsWithIno' | 'getIno' | 'readTextFile'>) => warningsOf(async () => [await impl.getFileTimestampsWithIno(path), await impl.getIno(path), await impl.readTextFile(path)])
      const port = await run({ getFileTimestampsWithIno, getIno, readTextFile })
      expect(port).toEqual(await run(legacy))
      if (name === 'missing.txt') expect(port.result).toEqual([false, null, ''])
      else expect(port.result.slice(1)).toEqual([expect.stringMatching(/^\d+$/), 'file.txt'])
    })
  }

  test('readTextFile keeps a BOM and replaces invalid bytes', async () => {
    const path = join(root, 'bom.txt')
    writeFileSync(path, Buffer.from([0xef, 0xbb, 0xbf, 0x61, 0xff, 0x62]))
    expect(await readTextFile(path)).toBe(await legacy.readTextFile(path))
  })

  test.each(['/Author/Book/1.MP3', 'Author/Book/1.mp3', '/Single.m4b', 'noext'])('getFilePathItemFromFileUpdate(%p)', (relPath) => {
    const update: PendingFileUpdate = { path: `/lib/${relPath}`, relPath, folderId: 'f', libraryId: 'l', type: 'added' }
    expect(JSON.stringify(getFilePathItemFromFileUpdate(update))).toBe(JSON.stringify(legacy.getFilePathItemFromFileUpdate(update)))
  })
})
