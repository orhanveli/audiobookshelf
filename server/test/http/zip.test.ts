import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hono } from 'hono'
import type { AppEnv } from '../../src/app'
import { zipResponse, type ZipEntry } from '../../src/http/zip'

const FIXTURE_BOOK = join(import.meta.dir, '../../../contract/fixtures/media/books/Author One/Series A/Book 1')
const LEGACY_ZIP = join(import.meta.dir, '../helpers/legacy-zip.cjs')

let dir: string
const quiet = [] as Array<{ mockRestore(): void }>
let book: string // a copy of the fixture folder plus the awkward entries below
beforeAll(() => {
  // the zip helper logs its byte count and skipped files, as legacy does
  for (const level of ['info', 'warn'] as const) quiet.push(spyOn(console, level).mockImplementation(() => {}))
  dir = mkdtempSync(join(tmpdir(), 'abs-zip-'))
  // The zip carries each file's mtime as a DOS time (local checkout time, 2 s resolution), so nothing is committed: both zips are built from this copy at test time.
  book = join(dir, 'Book 1')
  cpSync(FIXTURE_BOOK, book, { recursive: true })
  mkdirSync(join(book, 'Extras', 'Deep'), { recursive: true })
  mkdirSync(join(book, 'Empty folder'))
  writeFileSync(join(book, 'Extras', 'Deep', 'notes.txt'), 'some notes\n')
  writeFileSync(join(book, '.hidden file'), 'hidden')
  writeFileSync(join(book, 'zero.bin'), '')
  writeFileSync(join(book, 'Ünï Ж 日本.txt'), 'unicode name')
  writeFileSync(join(book, 'back\\slash.txt'), 'a backslash in the name')
  symlinkSync('Extras/Deep/notes.txt', join(book, 'link to notes'))
  utimesSync(join(book, 'zero.bin'), 1_000_000_000, 1_000_000_000) // 2001: before 2044, after 1980
  utimesSync(join(book, '.hidden file'), 300_000_000, 300_000_000) // 1979: the DOS epoch floor
})
afterAll(() => {
  quiet.forEach((spy) => spy.mockRestore())
  rmSync(dir, { recursive: true, force: true })
})

async function legacyZipFile(...args: string[]): Promise<string> {
  const out = join(dir, `legacy-${Math.random().toString(36).slice(2)}.zip`)
  const proc = Bun.spawn(['node', LEGACY_ZIP, ...args, out], { stderr: 'pipe', stdout: 'ignore' })
  expect(await proc.exited, await new Response(proc.stderr).text()).toBe(0)
  return out
}
const legacyZip = async (...args: string[]) => Buffer.from(await Bun.file(await legacyZipFile(...args)).arrayBuffer())

function mine(filename: string, entries: ZipEntry[]) {
  const app = new Hono<AppEnv>().get('/z', (c) => zipResponse(c, filename, entries))
  return app.request('/z')
}

/** name, flags, sizes, crc, mode of every central directory record: enough to tell two zips apart when the entry order may differ. */
function central(zip: Buffer) {
  const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  const count = zip.readUInt16LE(eocd + 10)
  let at = zip.readUInt32LE(eocd + 16)
  const records = []
  for (let i = 0; i < count; i++) {
    const nameLength = zip.readUInt16LE(at + 28)
    const extraLength = zip.readUInt16LE(at + 30)
    records.push({
      name: zip.subarray(at + 46, at + 46 + nameLength).toString('utf8'),
      flags: zip.readUInt16LE(at + 8),
      method: zip.readUInt16LE(at + 10),
      time: zip.readUInt32LE(at + 12),
      crc: zip.readUInt32LE(at + 16),
      size: zip.readUInt32LE(at + 24),
      attributes: zip.readUInt32LE(at + 38)
    })
    at += 46 + nameLength + extraLength + zip.readUInt16LE(at + 32)
  }
  return records
}

describe('zipResponse', () => {
  test('a directory zips to the same bytes as legacy zipDirectoryPipe', async () => {
    const res = await mine('Book 1.zip', [{ dir: book, name: '' }])
    const bytes = Buffer.from(await res.arrayBuffer())
    const expected = await legacyZip(book)
    // Legacy writes entries in the file system's readdir order (name order on APFS, arbitrary on ext4); this server sorts by name.
    // Same bytes whenever legacy's order is name order, else the same entries.
    const legacyNames = central(expected).map((e) => e.name)
    if (legacyNames.every((name, i) => i === 0 || legacyNames[i - 1]! < name)) {
      expect(bytes.length).toBe(expected.length)
      expect(bytes.equals(expected)).toBe(true)
    } else {
      expect(bytes.length).toBe(expected.length)
      const byName = (list: ReturnType<typeof central>) => list.sort((a, b) => (a.name < b.name ? -1 : 1))
      expect(byName(central(bytes))).toEqual(byName(central(expected)))
    }
    // the awkward entries are really in there
    const names = central(bytes).map((e) => e.name)
    for (const name of ['01.mp3', '02.mp3', 'Extras/', 'Extras/Deep/', 'Extras/Deep/notes.txt', 'Empty folder/', '.hidden file', 'zero.bin', 'Ünï Ж 日本.txt', 'back/slash.txt', 'link to notes']) expect(names).toContain(name)
  })

  test('headers: attachment, application/zip, streamed (no Content-Length, no ETag)', async () => {
    const res = await mine('Ünï Book.zip', [{ dir: book, name: '' }])
    expect(res.headers.get('content-type')).toBe('application/zip')
    expect(res.headers.get('content-disposition')).toBe(`attachment; filename="Ünï Book.zip"`)
    expect([res.headers.get('content-length'), res.headers.get('etag')]).toEqual([null, null])
    await res.arrayBuffer()
  })

  test('a name prefix and single files: the same entries as legacy zipDirectoriesPipe (order may differ)', async () => {
    const other = join(dir, 'Other')
    mkdirSync(other)
    writeFileSync(join(other, 'cover.jpg'), 'jpeg bytes')
    const single = join(dir, 'single.epub')
    writeFileSync(single, 'epub bytes')
    const res = await mine('both.zip', [
      { dir: book, name: 'Book 1' },
      { path: single, name: 'renamed.epub' },
      { dir: other, name: 'Other' }
    ])
    const expected = await legacyZip(
      '--entries',
      JSON.stringify([
        { path: book, isFile: false, name: 'Book 1' },
        { path: single, isFile: true, name: 'renamed.epub' },
        { path: other, isFile: false, name: 'Other' }
      ])
    )
    const byName = (list: ReturnType<typeof central>) => list.sort((a, b) => (a.name < b.name ? -1 : 1))
    expect(byName(central(Buffer.from(await res.arrayBuffer())))).toEqual(byName(central(expected)))
  })

  // Node rounds `stats.mtime` to the nearest millisecond, Bun cuts it off: 0.3 ms before an even second legacy's DOS time is already the next one.
  test('a file changed just before a full second gets the same time as in legacy', async () => {
    const edge = join(dir, 'edge')
    mkdirSync(edge)
    writeFileSync(join(edge, 'edge.txt'), 'edge')
    utimesSync(join(edge, 'edge.txt'), 1_700_000_001.9997, 1_700_000_001.9997)
    const bytes = Buffer.from(await (await mine('edge.zip', [{ dir: edge, name: '' }])).arrayBuffer())
    expect(central(bytes)).toEqual(central(await legacyZip(edge)))
  })

  test('a missing file is skipped, the rest is intact', async () => {
    const res = await mine('x.zip', [{ path: join(dir, 'gone.txt'), name: 'gone.txt' }, { path: join(book, 'zero.bin'), name: 'zero.bin' }])
    expect(central(Buffer.from(await res.arrayBuffer())).map((e) => e.name)).toEqual(['zero.bin'])
  })

  test('an empty list and a missing directory are a valid empty zip', async () => {
    const empty = Buffer.from(await (await mine('x.zip', [])).arrayBuffer())
    expect(empty.length).toBe(22)
    expect(Buffer.from(await (await mine('x.zip', [{ dir: join(dir, 'nope'), name: '' }])).arrayBuffer()).equals(empty)).toBe(true)
  })

  // ZIP64: a data descriptor with 8-byte sizes, zip64 extra in the central record, same bytes as legacy. Sparse, so cheap on disk.
  test('a file over 4 GiB is the same ZIP64 bytes as legacy', async () => {
    const huge = join(dir, 'huge')
    mkdirSync(huge)
    writeFileSync(join(huge, 'big.bin'), '')
    truncateSync(join(huge, 'big.bin'), 4 * 1024 ** 3 + 1000)
    const hash = createHash('sha256')
    let size = 0
    for await (const chunk of (await mine('huge.zip', [{ dir: huge, name: '' }])).body!) {
      hash.update(chunk)
      size += chunk.length
    }
    const expected = await legacyZipFile(huge)
    const expectedHash = createHash('sha256')
    for await (const chunk of Bun.file(expected).stream()) expectedHash.update(chunk)
    expect(size).toBe(Bun.file(expected).size)
    expect(hash.digest('hex')).toBe(expectedHash.digest('hex'))
  }, 120_000)
})
