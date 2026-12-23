import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { placeBackup } from '../../src/media-tools/original-files'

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
