import { afterEach, beforeEach, describe, expect, spyOn, test, type Mock } from 'bun:test'
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getFileMTimeMs, shouldIgnoreFile } from '../../src/lib/file-ignore'

const legacyFileUtils = require('../../../legacy/server/utils/fileUtils') as { shouldIgnoreFile: (p: string) => string | null }

describe('shouldIgnoreFile', () => {
  test.each(['/a/.hidden.mp3', '/a/.dir/b.mp3', '/a/@eaDir/b.jpg', '/a/b.PART', '/a/b.tempfile~', '/a/b.mp3', '/Author/Book/01.m4b'])('%s equals legacy fileUtils.shouldIgnoreFile', (path) => {
    expect(shouldIgnoreFile(path)).toBe(legacyFileUtils.shouldIgnoreFile(path))
  })

  test('answers each legacy reason', () => {
    expect([shouldIgnoreFile('/a/.hidden.mp3'), shouldIgnoreFile('/a/.dir/b.mp3'), shouldIgnoreFile('/a/@eaDir/b.jpg'), shouldIgnoreFile('/a/b.PART'), shouldIgnoreFile('/a/b.mp3')]).toEqual([
      'dotfile',
      'dotpath',
      '@eaDir directory',
      '.PART file',
      null
    ])
  })
})

describe('getFileMTimeMs', () => {
  let dir: string
  let error: Mock<typeof console.error>
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'abs-file-ignore-'))
    error = spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    error.mockRestore()
    rmSync(dir, { recursive: true, force: true })
  })

  test("answers the file's stat mtimeMs", async () => {
    const file = join(dir, 'a.mp3')
    writeFileSync(file, 'x')
    expect(await getFileMTimeMs(file)).toBe(statSync(file).mtimeMs)
    expect(error).not.toHaveBeenCalled()
  })

  test('answers 0 for a missing path and logs legacy error line with the error', async () => {
    expect(await getFileMTimeMs(join(dir, 'missing.mp3'))).toBe(0)
    expect(error).toHaveBeenCalledTimes(1)
    expect(error.mock.calls[0]![1]).toBe('[fileUtils] Failed to getFileMtimeMs')
    expect(error.mock.calls[0]![2]).toBeInstanceOf(Error)
  })
})
