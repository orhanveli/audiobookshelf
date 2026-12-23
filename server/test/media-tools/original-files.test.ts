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
})
