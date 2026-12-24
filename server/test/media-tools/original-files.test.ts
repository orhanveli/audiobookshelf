import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { placeBackup, removePartialBackups } from '../../src/media-tools/original-files'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'abs-original-files-'))
  writeFileSync(join(dir, 'src'), 'track')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('placeBackup', () => {
  test('a file that takes the name after the folder was listed is not replaced', async () => {
    const link = fsPromises.link
    const spy = spyOn(fsPromises, 'link').mockImplementationOnce(async (from, to) => {
      writeFileSync(to, 'just in time')
      return link(from, to)
    })
    try {
      expect(await placeBackup(join(dir, 'src'), join(dir, '01.mp3'))).toBe(join(dir, '01 (2).mp3'))
    } finally {
      spy.mockRestore()
    }
    expect(readFileSync(join(dir, '01.mp3'), 'utf8')).toBe('just in time')
    expect(readFileSync(join(dir, '01 (2).mp3'), 'utf8')).toBe('track')
    expect(readdirSync(dir)).toHaveLength(2)
  })

  test('a source that cannot be removed rejects and leaves no second link to it', async () => {
    const rm = fsPromises.rm
    const spy = spyOn(fsPromises, 'rm').mockImplementation(async (path, options) => {
      if (path === join(dir, 'src')) throw new Error('EACCES')
      return rm(path, options)
    })
    try {
      const error = await placeBackup(join(dir, 'src'), join(dir, '01.mp3')).catch((e: Error) => e)
      expect((error as Error).message).toBe('EACCES')
    } finally {
      spy.mockRestore()
    }
    expect(readdirSync(dir)).toEqual(['src'])
  })

  // A network mount can remove the file and lose the answer: the backup is then the only copy.
  test.each(['ENOENT', 'EIO'])('a source that is gone although its removal reports %s: the backup stays', async (code) => {
    const rm = fsPromises.rm
    const spy = spyOn(fsPromises, 'rm').mockImplementation(async (path, options) => {
      await rm(path, options)
      if (path === join(dir, 'src')) throw Object.assign(new Error(code), { code })
    })
    try {
      expect(await placeBackup(join(dir, 'src'), join(dir, '01.mp3'))).toBe(join(dir, '01.mp3'))
    } finally {
      spy.mockRestore()
    }
    expect(readdirSync(dir)).toEqual(['01.mp3'])
    expect(readFileSync(join(dir, '01.mp3'), 'utf8')).toBe('track')
  })

  test.each(['cannot be looked at', 'is another file by now'])('the removal fails and the source %s: the backup stays', async (state) => {
    const src = join(dir, 'src')
    const { lstat, rm } = fsPromises
    const spies = [
      spyOn(fsPromises, 'rm').mockImplementation(async (path, options) => {
        if (path !== src) return rm(path, options)
        if (state === 'is another file by now') {
          await rm(path)
          writeFileSync(src, 'new')
        }
        throw Object.assign(new Error('EIO'), { code: 'EIO' })
      }),
      spyOn(fsPromises, 'lstat').mockImplementation((async (path: string, options: undefined) => {
        if (path === src && state === 'cannot be looked at') throw Object.assign(new Error('EIO'), { code: 'EIO' })
        return lstat(path, options)
      }) as never)
    ]
    try {
      expect(await placeBackup(src, join(dir, '01.mp3'))).toBe(join(dir, '01.mp3'))
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
    expect(readFileSync(join(dir, '01.mp3'), 'utf8')).toBe('track')
  })
})

describe('removePartialBackups', () => {
  test('removes <uuid>.partial files directly in an item cache folder, nothing with a similar name or in another place', async () => {
    const id = crypto.randomUUID()
    const [items, item, other] = [join(dir, 'items'), join(dir, 'items', 'item-1'), join(dir, 'items', 'item-2')]
    mkdirSync(join(item, 'sub'), { recursive: true })
    mkdirSync(join(dir, 'elsewhere'))
    mkdirSync(join(item, `${crypto.randomUUID()}.partial`)) // a folder
    mkdirSync(other)
    const kept = [`${id}.partial.mp3`, `x${id}.partial`, `${id}.partial `, `${id}.PARTIAL`, `${id}`, `${id.slice(1)}.partial`, '01.partial', '.partial', '01.mp3', join('sub', `${id}.partial`)]
    for (const name of kept) writeFileSync(join(item, name), 'kept')
    writeFileSync(join(items, `${id}.partial`), 'not in an item folder')
    writeFileSync(join(dir, 'elsewhere', `${id}.partial`), 'behind a link')
    symlinkSync(join(dir, 'elsewhere'), join(items, 'link'))
    symlinkSync(join(dir, 'src'), join(item, `${crypto.randomUUID()}.partial`))
    const before = readdirSync(dir, { recursive: true }).sort()

    for (const folder of [item, item, other]) writeFileSync(join(folder, `${crypto.randomUUID()}.partial`), 'half')
    await removePartialBackups(items)
    expect(readdirSync(dir, { recursive: true }).sort()).toEqual(before)
  })

  test('no item cache yet: nothing to do; a file that cannot be removed does not stop the others or the start', async () => {
    await removePartialBackups(join(dir, 'missing'))
    mkdirSync(join(dir, 'items', 'item-1'), { recursive: true })
    const paths = [1, 2].map(() => join(dir, 'items', 'item-1', `${crypto.randomUUID()}.partial`)).sort()
    for (const path of paths) writeFileSync(path, 'half')
    const rm = fsPromises.rm
    const spy = spyOn(fsPromises, 'rm').mockImplementationOnce(() => Promise.reject(new Error('EACCES'))).mockImplementation(rm)
    const error = spyOn(console, 'error').mockImplementation(() => {})
    try {
      await removePartialBackups(join(dir, 'items'))
      expect(error).toHaveBeenCalledTimes(1)
    } finally {
      spy.mockRestore()
      error.mockRestore()
    }
    expect(readdirSync(join(dir, 'items', 'item-1'))).toHaveLength(1)
  })
})
