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
  const port = await warningsOf(async () => (await recurseFiles(path, relPathToReplace)).files)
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
      expect((await recurseFiles('/test')).files).toEqual([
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
    const { files: expected } = await recurseFiles(root)
    const readdir = fsPromises.readdir as (path: string) => Promise<string[]>
    const reversed = spyOn(fsPromises, 'readdir').mockImplementation((async (path: string) => (await readdir(path)).sort().reverse()) as unknown as typeof fsPromises.readdir)
    try {
      expect((await recurseFiles(root)).files).toEqual(expected)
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

  // Upstream #5843: legacy leaves both out without a word, and a library scan then takes the items below for deleted.
  describe('what could not be read (not as legacy)', () => {
    const failing = async (errors: Record<string, string>, call: 'stat' | 'readdir', run: () => Promise<unknown>) => {
      const real = fsPromises[call] as (path: string, ...rest: unknown[]) => Promise<unknown>
      const spy = spyOn(fsPromises, call).mockImplementation((async (path: string, ...rest: unknown[]) => {
        const code = errors[path.replace(root, '')]
        if (code) throw Object.assign(new Error(`${code}: failed`), { code })
        return real(path, ...rest)
      }) as never)
      try {
        await run()
      } finally {
        spy.mockRestore()
      }
    }

    test.skipIf(process.getuid?.() === 0)('a folder that cannot be listed, and the entries of one that cannot be entered, are reported and logged', async () => {
      write('a.mp3', 'Closed/b.mp3', 'Deep/Listed/c.mp3')
      chmodSync(join(root, 'Closed'), 0)
      chmodSync(join(root, 'Deep/Listed'), 0o600)
      try {
        const { result, lines } = await warningsOf(() => recurseFiles(root))
        expect(result.files.map((item) => item.path)).toEqual(['a.mp3'])
        expect(result.unread.map(({ path, error }) => [path, error.code]).sort()).toEqual([['Closed', 'EACCES'], ['Deep/Listed/c.mp3', 'EACCES']])
        expect(lines).toHaveLength(2)
        expect(JSON.stringify(lines)).toContain(`Recurse files could not read \\"${join(root, 'Closed')}\\"`)
      } finally {
        chmodSync(join(root, 'Closed'), 0o755)
        chmodSync(join(root, 'Deep/Listed'), 0o755)
      }
    })

    test.each(['EIO', 'ETIMEDOUT', 'ENOTCONN', 'ESTALE'])('%s from a network mount: reported', async (code) => {
      write('Author/Book/1.mp3', 'Other/2.mp3')
      await failing({ '/Author': code }, 'readdir', async () => {
        const { files, unread } = await recurseFiles(root)
        expect([files.map((item) => item.path), unread.map((item) => [item.path, item.error.code])]).toEqual([['Other/2.mp3'], [['Author', code]]])
      })
      await failing({ '/Author/Book': code }, 'stat', async () => expect((await recurseFiles(root)).unread).toMatchObject([{ path: 'Author/Book' }]))
    })

    test.each(['ENOENT', 'ENOTDIR'])('%s below the root: deleted meanwhile, not reported', async (code) => {
      write('Author/Book/1.mp3')
      for (const call of ['stat', 'readdir'] as const) {
        await failing({ '/Author/Book': code }, call, async () => expect(await recurseFiles(root)).toEqual({ files: [], unread: [] }))
      }
    })

    test('the root itself is reported with path "", also when it does not exist', async () => {
      expect(await recurseFiles(join(root, 'missing'))).toMatchObject({ files: [], unread: [{ path: '', error: { code: 'ENOENT' } }] })
      await failing({ '': 'EIO' }, 'readdir', async () => expect(await recurseFiles(root)).toMatchObject({ files: [], unread: [{ path: '', error: { code: 'EIO' } }] }))
    })

    test('an ignored folder that cannot be read is not reported: its files would not count', async () => {
      write('@eaDir/x.mp3', '.Trash/x.mp3', 'Skip/.ignore', 'Skip/Sub/x.mp3', 'a.mp3')
      await failing({ '/@eaDir': 'EIO', '/.Trash': 'EIO', '/Skip/Sub': 'EIO' }, 'readdir', async () => {
        const { files, unread } = await recurseFiles(root)
        expect([files.map((item) => item.path), unread]).toEqual([['a.mp3'], []])
      })
    })

    test('a symlink to a parent folder does not end in an endless walk', async () => {
      write('Author/Book/1.mp3')
      symlinkSync(root, join(root, 'Author/Book/up'))
      symlinkSync(join(root, 'Author'), join(root, 'Author/again'))
      expect((await recurseFiles(root)).files.map((item) => item.path)).toEqual(['Author/Book/1.mp3'])
    })
  })

  // Upstream #5808.
  test('files are looked up several at a time, but never too many', async () => {
    write(...Array.from({ length: 60 }, (_, i) => `Author ${i % 20}/Book ${i}/1.mp3`))
    const { files: expected } = await recurseFiles(root)
    let [running, most] = [0, 0]
    const real = fsPromises.stat as (path: string) => Promise<unknown>
    // The later an entry is asked for, the sooner it answers.
    let wait = 20
    const spy = spyOn(fsPromises, 'stat').mockImplementation((async (path: string) => {
      most = Math.max(most, ++running)
      await Bun.sleep((wait = wait > 1 ? wait - 1 : 20))
      running--
      return real(path)
    }) as never)
    try {
      expect((await recurseFiles(root)).files).toEqual(expected)
    } finally {
      spy.mockRestore()
    }
    expect(expected).toHaveLength(60)
    expect(most).toBe(16)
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
