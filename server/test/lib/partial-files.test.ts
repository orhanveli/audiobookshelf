import { afterEach, beforeEach, expect, setSystemTime, spyOn, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { shouldIgnoreFile } from '../../src/lib/file-ignore'
import { removeOldPartials, removePartials, removePartialsNextTo, withPartial } from '../../src/lib/partial-files'

let dir: string
let quiet: ReturnType<typeof spyOn>
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'abs-partial-'))
  quiet = spyOn(console, 'info').mockImplementation(() => {})
})
afterEach(() => {
  setSystemTime()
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

const HOUR = 60 * 60 * 1000
const inHours = (hours: number) => setSystemTime(new Date(Date.now() + hours * HOUR))

test('of files a scan has listed, only leftovers that have not changed for a day are removed', async () => {
  const [old, link, folder] = [leftover(), leftover(), leftover()]
  const others = ['01.mp3', '.mine.partial', `${crypto.randomUUID()}.partial`]
  for (const name of [...others, old]) writeFileSync(join(dir, name), '')
  symlinkSync(join(dir, '01.mp3'), join(dir, link))
  mkdirSync(join(dir, folder))
  const removeAll = () => removeOldPartials(readdirSync(dir).map((name) => join(dir, name)))
  // A copy that keeps the date of its source looks old, but its inode has just changed.
  utimesSync(join(dir, old), 1, 1)
  inHours(23)
  await removeAll()
  expect(readdirSync(dir)).toContain(old)
  inHours(2)
  await withPartial(dir, async (partial) => {
    writeFileSync(partial, 'half')
    await removeAll()
    expect(readdirSync(dir).sort()).toEqual([...others, link, folder, basename(partial)].sort())
  })
})

test('a leftover that is gone already is no problem', async () => {
  await removeOldPartials([join(dir, leftover()), join(dir, 'no-such-folder', leftover())])
})
