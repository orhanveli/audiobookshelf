import { afterAll, beforeAll, expect, setSystemTime, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { libraryFileFromPath } from '../../src/scanner/file-objects'
import { silenceConsole, warningsOf } from './log-lines'

// @ts-expect-error legacy CommonJS, no types
const LegacyLibraryFile = (await import('../../../legacy/server/objects/files/LibraryFile')).default as new () => { setDataFromPath(path: string, relPath: string): Promise<void>; toJSON(): unknown }

silenceConsole()

const NAMES = ['01.mp3', 'Cover.JPG', 'book.epub', 'desc.txt', 'metadata.opf', 'x.unknown', 'noext']
let root: string
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'abs-file-objects-'))
  for (const name of NAMES) writeFileSync(join(root, name), name)
  setSystemTime(new Date('2026-01-02T03:04:05.678Z'))
})
afterAll(() => {
  setSystemTime()
  rmSync(root, { recursive: true, force: true })
})

// `missing.mp3`: a failed stat has no `ino` key in JSON and null sizes and times.
test.each([...NAMES, 'missing.mp3'])('oracle: libraryFileFromPath(%p), keys in order', async (name) => {
  const legacy = await warningsOf(async () => {
    const file = new LegacyLibraryFile()
    await file.setDataFromPath(join(root, name), `CD1/${name}`)
    return JSON.stringify(file.toJSON())
  })
  const port = await warningsOf(async () => JSON.stringify(await libraryFileFromPath(join(root, name), `CD1/${name}`)))
  expect(port).toEqual(legacy)
})
