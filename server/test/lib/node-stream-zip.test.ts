import { ZipArchive } from 'archiver'
import { afterEach, describe, expect, test } from 'bun:test'
import { randomBytes } from 'node:crypto'
import * as fs from 'node:fs'
import { existsSync, fstatSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { buffer } from 'node:stream/consumers'
import StreamZip from '../../src/lib/node-stream-zip.cjs'
import { writeBackupZip, zip64WithBadDirectory } from '../helpers/backup-zip'

function write(bytes: Uint8Array): string {
  const path = join(mkdtempSync(join(tmpdir(), 'abs-zip-')), 'file.zip')
  writeFileSync(path, bytes)
  return path
}

test('a zip64 directory outside the file is an error of entries(), not an uncaught exception', async () => {
  await expect(new StreamZip.async({ file: write(zip64WithBadDirectory()) }).entries()).rejects.toThrow()
})

test('a file that is not a zip is closed again', async () => {
  const path = write(Buffer.from('not a zip'))
  const openFiles = () => readdirSync('/dev/fd').length
  const before = openFiles()
  for (let i = 0; i < 30; i++) await expect(new StreamZip.async({ file: path }).entries()).rejects.toThrow('Bad archive')
  await Bun.sleep(20) // closed in the background
  expect(openFiles()).toBeLessThan(before + 10)
})

test('a read error in the middle of a compressed entry is an error of its stream, not an uncaught exception', async () => {
  const archive = new ZipArchive()
  archive.append(randomBytes(5_000_000), { name: 'big' })
  const [bytes] = await Promise.all([buffer(archive), archive.finalize()])
  const zip = new StreamZip.async({ file: write(bytes) })
  const stream = await zip.stream('big')
  await zip.close() // the next read fails: bad file descriptor
  await expect(buffer(stream)).rejects.toThrow('EBADF')
})

/** The reader's own `fs`, replaced for one test. */
const setFs = (replaced: object) => (StreamZip as unknown as { setFs(fs: object): void }).setFs({ ...fs, ...replaced })
afterEach(() => setFs({}))

/** A zip of stored entries, changed by `patch` before it is written. */
async function patched(entries: Record<string, string | Uint8Array>, patch: (bytes: Buffer, directory: number) => Buffer | void) {
  const path = write(new Uint8Array())
  await writeBackupZip(path, entries)
  const bytes = readFileSync(path)
  writeFileSync(path, patch(bytes, bytes.indexOf('PK\x01\x02')) ?? bytes)
  return { path, out: join(dirname(path), 'out') }
}

/** The entry `a` says it starts at 2^60, past what `fs.read` takes. */
const farEntry = () =>
  patched({ a: 'x' }, (bytes, directory) => {
    const extra = Buffer.alloc(12)
    extra.writeUInt16LE(1, 0) // zip64
    extra.writeUInt16LE(8, 2)
    extra.writeBigUInt64LE(2n ** 60n, 4)
    bytes.writeUInt16LE(extra.length, directory + 30)
    bytes.writeUInt32LE(0xffffffff, directory + 42)
    const end = bytes.length - 22
    bytes.writeUInt32LE(bytes.readUInt32LE(end + 12) + extra.length, end + 12)
    return Buffer.concat([bytes.subarray(0, end), extra, bytes.subarray(end)])
  })

describe('extract', () => {
  test('writes one entry to a file and a folder entry into a folder', async () => {
    const { path, out } = await patched({ 'd/a': 'A', 'd/e/b': 'B', c: 'C' }, () => {})
    const zip = new StreamZip.async({ file: path })
    await zip.extract('c', out)
    fs.mkdirSync(`${out}-dir`)
    await zip.extract('d/', `${out}-dir`)
    await zip.close()
    expect([out, `${out}-dir/a`, `${out}-dir/e/b`].map((file) => readFileSync(file, 'utf8'))).toEqual(['C', 'A', 'B'])
  })

  test('an entry offset past what fs.read takes is an error of the call', async () => {
    const { path, out } = await farEntry()
    const zip = new StreamZip.async({ file: path })
    await expect(zip.extract('a', out)).rejects.toThrow('position')
    await expect(zip.extract(null, dirname(out))).rejects.toThrow('position')
    await expect(zip.entryData('a')).rejects.toThrow('position')
    await zip.close()
  })

  test('an entry that fails before the output file is open closes that file, not the archive', async () => {
    const { path, out } = await patched({ a: 'not deflate data' }, (bytes, directory) => {
      bytes.writeUInt16LE(8, 8) // method: deflate
      bytes.writeUInt16LE(8, directory + 10)
    })
    const opened: Record<string, number> = {}
    const closed: number[] = []
    setFs({
      open: (file: string, flags: string, done: (error: Error | null, fd: number) => void) =>
        fs.open(file, flags, (error, fd) => {
          opened[flags] = fd
          setTimeout(() => done(error, fd), flags === 'w' ? 50 : 0)
        }),
      close: (fd: number, done: () => void) => {
        closed.push(fd)
        fs.close(fd, done)
      }
    })
    const zip = new StreamZip.async({ file: path })
    await expect(zip.extract('a', out)).rejects.toThrow()
    expect(closed).toEqual([opened.w!])
    await zip.close()
    expect(closed).toEqual([opened.w!, opened.r!])
  })

  test('a failed write is an error of the call and closes the output file', async () => {
    const { path, out } = await patched({ a: randomBytes(500_000) }, () => {})
    writeFileSync(out, '')
    let output = -1
    // A descriptor opened for reading: every write to it fails.
    setFs({
      open: (file: string, flags: string, done: (error: Error | null, fd: number) => void) =>
        fs.open(file, 'r', (error, fd) => {
          if (flags === 'w') output = fd
          done(error, fd)
        })
    })
    const zip = new StreamZip.async({ file: path })
    await expect(zip.extract('a', out)).rejects.toThrow('EBADF')
    await Bun.sleep(20)
    expect(() => fstatSync(output)).toThrow('EBADF')
    await zip.close()
  })
})

test('a NUL byte in an entry name is a malicious entry', async () => {
  const { path } = await patched({ 'd/a\0b': 'x' }, () => {})
  await expect(new StreamZip.async({ file: path }).entries()).rejects.toThrow('Malicious entry')
})

/** 5 MB of deflated `x` under `a`, with sizes in a data descriptor (flag bit 3). */
async function deflated() {
  const archive = new ZipArchive()
  archive.append(Buffer.alloc(5_000_000, 'x'), { name: 'a' })
  const [bytes] = await Promise.all([buffer(archive), archive.finalize()])
  return bytes
}
const sayTenBytes = (bytes: Buffer) => void bytes.writeUInt32LE(10, bytes.indexOf('PK\x01\x02') + 24)

test.each(['flag bit 3', 'sizes in the local header'])('no more is unpacked than the central directory says: %s', async (kind) => {
  const bytes = await deflated()
  const directory = bytes.indexOf('PK\x01\x02')
  if (kind !== 'flag bit 3') {
    // The local header tells the truth, only the directory lies.
    for (const flags of [6, directory + 8]) bytes.writeUInt16LE(bytes.readUInt16LE(flags) & ~8, flags)
    bytes.copy(bytes, 14, directory + 16, directory + 28)
  }
  sayTenBytes(bytes)
  const path = write(bytes)
  const out = join(dirname(path), 'out')
  const zip = new StreamZip.async({ file: path })
  await expect(zip.entryData('a')).rejects.toThrow('Invalid')
  let received = 0
  const read = async () => {
    for await (const chunk of await zip.stream('a')) received += chunk.length
  }
  await expect(read()).rejects.toThrow('Invalid')
  expect(received).toBe(0)
  await expect(zip.extract('a', out)).rejects.toThrow('Invalid')
  expect(existsSync(out) ? statSync(out).size : 0).toBe(0)
  expect((await zip.entries())['a']!.size).toBe(10) // still what a caller checks before a second read
  await zip.close()
})

test('an entry with flag bit 3 and a true size reads whole', async () => {
  const zip = new StreamZip.async({ file: write(await deflated()) })
  expect((await zip.entryData('a')).equals(Buffer.alloc(5_000_000, 'x'))).toBe(true)
  await zip.close()
})

test('entries named like members every object inherits are entries like any other', async () => {
  const names = ['__proto__', 'constructor', 'toString']
  const files = Object.fromEntries(names.flatMap((name) => [[name, `file ${name}`], [`d/${name}/a`, `in ${name}`]]))
  const { path, out } = await patched(files, () => {})
  const zip = new StreamZip.async({ file: path })
  const entries = await zip.entries()
  expect(Object.keys(entries).sort()).toEqual(Object.keys(files).sort())
  for (const name of names) {
    expect(entries[name]!.size).toBe(`file ${name}`.length)
    expect((await zip.entryData(name)).toString()).toBe(`file ${name}`)
    await zip.extract(name, out)
    expect(readFileSync(out, 'utf8')).toBe(`file ${name}`)
  }
  fs.mkdirSync(`${out}-dir`)
  await zip.extract('d/', `${out}-dir`)
  for (const name of names) expect(readFileSync(join(`${out}-dir`, name, 'a'), 'utf8')).toBe(`in ${name}`)
  await zip.close()

  // Without such entries the names are not found.
  const other = new StreamZip.async({ file: (await patched({ a: 'x' }, () => {})).path })
  for (const name of names) await expect(other.entryData(name)).rejects.toThrow('Entry not found')
  await other.close()
})

test.each(['__proto__', 'constructor', 'toString'])('an entry named %s gives no more than the central directory says', async (name) => {
  const { path } = await patched({ [name]: 'x'.repeat(1000) }, (bytes, directory) => void bytes.writeUInt32LE(10, directory + 24))
  const zip = new StreamZip.async({ file: path })
  expect((await zip.entries())[name]!.size).toBe(10)
  await expect(zip.entryData(name)).rejects.toThrow('Invalid')
  await zip.close()
})
