import { ZipArchive } from 'archiver'
import { expect, test } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buffer } from 'node:stream/consumers'
import StreamZip from '../../src/lib/node-stream-zip.cjs'
import { zip64WithBadDirectory } from '../helpers/backup-zip'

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
