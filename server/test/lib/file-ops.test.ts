import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import * as fs from 'node:fs'
import { chmodSync, chownSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { shouldIgnoreFile } from '../../src/lib/file-ignore'
import { copyFileOver, isWritable, moveFile } from '../../src/lib/file-ops'

// @ts-expect-error legacy CommonJS, no types
const legacy = (await import('../../../legacy/server/utils/fileUtils')).default as {
  isWritable(directory: string): Promise<boolean>
}
// @ts-expect-error legacy CommonJS, no types
const legacyFs = (await import('../../../legacy/server/libs/fsExtra')).default as { copy(src: string, dest: string, opts: { overwrite: boolean }): Promise<void> }

let dir: string
let quiet: ReturnType<typeof spyOn>[]
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'abs-file-ops-'))
  quiet = (['log', 'info', 'debug', 'error'] as const).map((m) => spyOn(console, m).mockImplementation(() => {}))
})
// The read-only dir stays empty, so its parent can still remove it.
afterEach(() => {
  for (const s of quiet) s.mockRestore()
  rmSync(dir, { recursive: true, force: true })
})

describe('isWritable', () => {
  test('a writable directory: true, as legacy, and the test file is gone', async () => {
    expect(await isWritable(dir)).toBe(await legacy.isWritable(dir))
    expect(await isWritable(dir)).toBe(true)
    expect(readdirSync(dir)).toEqual([])
  })

  test('the test file is one that scans ignore', async () => {
    const write = spyOn(fsPromises, 'writeFile')
    try {
      await isWritable(dir)
      expect(write.mock.calls.map(([path]) => shouldIgnoreFile(String(path)))).toEqual(['dotfile'])
    } finally {
      write.mockRestore()
    }
  })

  test.skipIf(process.getuid?.() === 0)('a 0o555 directory: false, as legacy', async () => {
    const ro = join(dir, 'ro')
    mkdirSync(ro, { mode: 0o555 })
    chmodSync(ro, 0o555)
    expect(await legacy.isWritable(ro)).toBe(false)
    expect(await isWritable(ro)).toBe(false)
  })

  test('a missing directory: false, as legacy', async () => {
    const missing = join(dir, 'missing')
    expect(await legacy.isWritable(missing)).toBe(false)
    expect(await isWritable(missing)).toBe(false)
  })
})

describe('copyFileOver', () => {
  const impls = { legacy: (src: string, dest: string) => legacyFs.copy(src, dest, { overwrite: true }), ours: copyFileOver }
  /** Runs `scenario` for legacy and the port, each in its own directory, and expects the same outcome; answers it. */
  async function sameAsLegacy<T>(scenario: (copy: typeof copyFileOver, dir: string) => Promise<T>): Promise<T> {
    const [legacyResult, result] = await Promise.all(
      Object.entries(impls).map(async ([name, copy]) => {
        const own = join(dir, name)
        mkdirSync(own)
        return scenario(copy, own)
      })
    )
    expect(result).toEqual(legacyResult!)
    return result!
  }
  const messageOf = (copy: Promise<void>, own: string) => copy.then(() => null, (e: Error) => e.message.replaceAll(own, ''))

  test("replaces an existing file and a symlink (not the file it points to); dest gets src's mode", async () => {
    const outcome = await sameAsLegacy(async (copy, own) => {
      const [src, plain, link, target] = ['src', 'plain', 'link', 'target'].map((n) => join(own, n)) as [string, string, string, string]
      writeFileSync(src, 'new')
      chmodSync(src, 0o640)
      writeFileSync(plain, 'old, longer')
      writeFileSync(target, 'target')
      symlinkSync(target, link)
      await copy(src, plain)
      await copy(src, link)
      return [plain, link, target].map((p) => [readFileSync(p, 'utf8'), lstatSync(p).isSymbolicLink(), (statSync(p).mode & 0o777) === 0o640])
    })
    expect(outcome).toEqual([['new', false, true], ['new', false, true], ['target', false, false]])
  })

  test('the same file (a hard link) and a directory as dest are refused and stay', async () => {
    const outcome = await sameAsLegacy(async (copy, own) => {
      const [src, hard, folder] = ['src', 'hard', 'folder'].map((n) => join(own, n)) as [string, string, string]
      writeFileSync(src, 'bytes')
      linkSync(src, hard)
      mkdirSync(folder)
      return [await messageOf(copy(src, src), own), await messageOf(copy(src, hard), own), await messageOf(copy(src, folder), own), readFileSync(src, 'utf8'), readFileSync(hard, 'utf8'), statSync(folder).isDirectory()]
    })
    expect(outcome).toEqual(['Source and destination must not be the same.', 'Source and destination must not be the same.', "Cannot overwrite directory '/folder' with non-directory '/src'.", 'bytes', 'bytes', true])
  })

  test('a missing src rejects and dest stays', async () => {
    const dest = join(dir, 'dest')
    writeFileSync(dest, 'keep')
    expect(await copyFileOver(join(dir, 'nope'), dest).catch((e: NodeJS.ErrnoException) => e.code)).toBe('ENOENT')
    expect(readFileSync(dest, 'utf8')).toBe('keep')
  })

  test('a symlink as src is followed; legacy recreates the link, broken when its target is relative (porting/items.md)', async () => {
    writeFileSync(join(dir, 'target'), 'bytes')
    symlinkSync('target', join(dir, 'link'))
    mkdirSync(join(dir, 'out'))
    await impls.legacy(join(dir, 'link'), join(dir, 'out', 'legacy'))
    expect(lstatSync(join(dir, 'out', 'legacy')).isSymbolicLink()).toBe(true)
    expect(existsSync(join(dir, 'out', 'legacy'))).toBe(false)
    await copyFileOver(join(dir, 'link'), join(dir, 'out', 'ours'))
    expect(lstatSync(join(dir, 'out', 'ours')).isFile()).toBe(true)
    expect(readFileSync(join(dir, 'out', 'ours'), 'utf8')).toBe('bytes')
  })

  describe('when fs.copyFile fails', () => {
    const src = () => join(dir, 'src.bin')
    const dest = () => join(dir, 'dest.bin')
    const bytes = Buffer.alloc(3 * 1024 * 1024, 'audiobookshelf')
    let copyFile: ReturnType<typeof spyOn>
    const failWith = (code: string) => {
      copyFile = spyOn(fsPromises, 'copyFile').mockRejectedValue(Object.assign(new Error(code), { code }))
    }
    beforeEach(() => {
      writeFileSync(src(), bytes)
      chmodSync(src(), 0o640)
    })
    afterEach(() => copyFile.mockRestore())

    test('EPERM: streams the file, same bytes and mode', async () => {
      failWith('EPERM')
      await copyFileOver(src(), dest())
      expect(copyFile).toHaveBeenCalledTimes(1)
      expect(readFileSync(dest()).equals(bytes)).toBe(true)
      expect(statSync(dest()).mode & 0o777).toBe(0o640)
    })

    test('EPERM and the stream fails halfway: rejects with the stream error, no partial dest', async () => {
      failWith('EPERM')
      let partial = false
      const read = spyOn(fs, 'createReadStream').mockImplementation((() =>
        Readable.from(
          (async function* () {
            yield bytes.subarray(0, 1024 * 1024)
            await Bun.sleep(20)
            partial = existsSync(dest())
            throw new Error('read failed')
          })()
        )) as unknown as typeof fs.createReadStream)
      try {
        expect(await messageOf(copyFileOver(src(), dest()), dir)).toBe('read failed')
      } finally {
        read.mockRestore()
      }
      expect(partial).toBe(true)
      expect(existsSync(dest())).toBe(false)
    })

    test('any other error rejects, nothing is streamed', async () => {
      failWith('ENOSPC')
      expect(await messageOf(copyFileOver(src(), dest()), dir)).toBe('ENOSPC')
      expect(existsSync(dest())).toBe(false)
    })
  })
})

describe('moveFile', () => {
  const src = () => join(dir, 'new.mp3')
  const dest = () => join(dir, 'old.mp3')
  beforeEach(() => {
    writeFileSync(src(), 'new')
    writeFileSync(dest(), 'original')
  })
  /** `moveFile` on a mount that refuses the rename, and the copy too when `copy` is given. */
  async function refused(copy?: string) {
    const fail = (name: 'rename' | 'copyFile', code: string) => spyOn(fsPromises, name).mockRejectedValue(Object.assign(new Error(code), { code }))
    const spies = [fail('rename', 'EPERM'), ...(copy ? [fail('copyFile', copy)] : [])]
    try {
      return await moveFile(src(), dest()).then(() => 'moved', (error: NodeJS.ErrnoException) => error.code)
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
  }

  test('a missing source leaves dest as it is', async () => {
    rmSync(src())
    expect(await moveFile(src(), dest()).catch((error: NodeJS.ErrnoException) => error.code)).toBe('ENOENT')
    expect(readFileSync(dest(), 'utf8')).toBe('original')
  })

  test('a refused rename never touches a dest with content; the source stays', async () => {
    expect(await refused()).toBe('EPERM')
    expect([readFileSync(dest(), 'utf8'), readFileSync(src(), 'utf8')]).toEqual(['original', 'new'])
  })

  test.each([undefined, 'EPERM'])('a refused rename copies into an empty dest (a reserved name), copyFile failing with %p', async (copy) => {
    writeFileSync(dest(), '')
    expect(await refused(copy)).toBe('moved')
    expect([readFileSync(dest(), 'utf8'), existsSync(src())]).toEqual(['new', false])
  })

  test('a mount that removes dest and then fails the rename: the new bytes are copied', async () => {
    const rename = spyOn(fsPromises, 'rename').mockImplementation(async (_, to) => {
      rmSync(to as string)
      throw Object.assign(new Error('EIO'), { code: 'EIO' })
    })
    try {
      await moveFile(src(), dest())
    } finally {
      rename.mockRestore()
    }
    expect([readFileSync(dest(), 'utf8'), existsSync(src())]).toEqual(['new', false])
  })

  test.each(['original', ''])('dest with the content %p keeps its mode, and its owner when the server may give files away', async (content) => {
    writeFileSync(dest(), content)
    chmodSync(dest(), 0o640)
    const root = process.getuid!() === 0
    if (root) chownSync(dest(), 1000, 1000)
    await moveFile(src(), dest())
    expect(readFileSync(dest(), 'utf8')).toBe('new')
    expect(statSync(dest()).mode & 0o777).toBe(0o640)
    if (root) expect([statSync(dest()).uid, statSync(dest()).gid]).toEqual([1000, 1000])
  })
})
