import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { shouldIgnoreFile } from '../../src/lib/file-ignore'
import { removePartials, removePartialsNextTo, withPartial } from '../../src/lib/partial-files'

let dir: string
let quiet: ReturnType<typeof spyOn>
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'abs-partial-'))
  quiet = spyOn(console, 'info').mockImplementation(() => {})
})
afterEach(() => {
  quiet.mockRestore()
  rmSync(dir, { recursive: true, force: true })
})
const leftover = () => `.${crypto.randomUUID()}.partial`

test('a partial file is hidden from scans, and gone after a failure', async () => {
  let name = ''
  const run = withPartial(dir, async (partial) => {
    writeFileSync(partial, 'half')
    name = basename(partial)
    throw new Error('disk full')
  })
  await expect(run).rejects.toThrow('disk full')
  expect(shouldIgnoreFile(name)).toBe('dotfile')
  expect(readdirSync(dir)).toEqual([])
})

test('removes leftovers by their exact name only, and none that is being written', async () => {
  const others = ['01.mp3', '.mine.partial', `${crypto.randomUUID()}.partial`, `${leftover()}.mp3`, '.Book.m4b']
  for (const name of [...others, leftover(), leftover()]) writeFileSync(join(dir, name), '')
  const folder = leftover()
  mkdirSync(join(dir, folder))
  await withPartial(dir, async (partial) => {
    writeFileSync(partial, 'half')
    await removePartials(dir)
    expect(readdirSync(dir).sort()).toEqual([...others, folder, basename(partial)].sort())
  })
})

test('looks next to the file a symlink points to', async () => {
  mkdirSync(join(dir, 'book'))
  mkdirSync(join(dir, 'elsewhere'))
  writeFileSync(join(dir, 'elsewhere/real.mp3'), '')
  writeFileSync(join(dir, 'elsewhere', leftover()), '')
  symlinkSync(join(dir, 'elsewhere/real.mp3'), join(dir, 'book/01.mp3'))
  await removePartialsNextTo([join(dir, 'book/01.mp3')])
  expect(readdirSync(join(dir, 'elsewhere'))).toEqual(['real.mp3'])
})

test('a file that is being written stays when its folder is cleaned through another path', async () => {
  mkdirSync(join(dir, 'book'))
  symlinkSync(join(dir, 'book'), join(dir, 'link'))
  await withPartial(join(dir, 'link'), async (partial) => {
    writeFileSync(partial, 'half')
    await removePartials(join(dir, 'book'))
    expect(readdirSync(join(dir, 'book'))).toEqual([basename(partial)])
  })
})
