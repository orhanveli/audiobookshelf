import { crc32 } from 'node:zlib'
import { writeFile } from 'node:fs/promises'

/** Writes a zip of stored entries under exactly the given names, traversal names included, to build good and bad backups. */
export async function writeBackupZip(path: string, entries: Record<string, string | Uint8Array>): Promise<void> {
  const files: Buffer[] = []
  const directory: Buffer[] = []
  let offset = 0
  for (const [entryName, content] of Object.entries(entries)) {
    const name = Buffer.from(entryName)
    const data = Buffer.from(content as Uint8Array)
    // Shared by both headers: version 2.0, UTF-8 names, stored, 1980-01-01, crc, sizes, name length, no extra field.
    const common = Buffer.alloc(26)
    common.writeUInt16LE(20, 0)
    common.writeUInt16LE(0x0800, 2)
    common.writeUInt16LE(0x21, 8)
    common.writeUInt32LE(crc32(data), 10)
    common.writeUInt32LE(data.length, 14)
    common.writeUInt32LE(data.length, 18)
    common.writeUInt16LE(name.length, 22)
    const central = Buffer.alloc(14) // comment length, disk, attributes, then the local header's offset
    central.writeUInt32LE(offset, 10)
    files.push(Buffer.from('PK\x03\x04'), common, name, data)
    directory.push(Buffer.from('PK\x01\x02'), Buffer.from([20, 0]), common, central, name)
    offset += 30 + name.length + data.length
  }
  const size = directory.reduce((n, b) => n + b.length, 0)
  const count = Object.keys(entries).length
  const end = Buffer.alloc(18)
  end.writeUInt16LE(count, 4)
  end.writeUInt16LE(count, 6)
  end.writeUInt32LE(size, 8)
  end.writeUInt32LE(offset, 12)
  await writeFile(path, Buffer.concat([...files, ...directory, Buffer.from('PK\x05\x06'), end]))
}

/** A zip64 whose central directory claims to start far behind the end of the file. */
export function zip64WithBadDirectory(): Buffer {
  const directory = Buffer.alloc(56)
  directory.write('PK\x06\x06', 'latin1')
  directory.writeBigUInt64LE(1n, 24) // entries on this disk
  directory.writeBigUInt64LE(1n, 32) // entries
  directory.writeBigUInt64LE(46n, 40) // size
  directory.writeBigUInt64LE(1_000_000_000_000n, 48) // offset
  const locator = Buffer.alloc(20)
  locator.write('PK\x06\x07', 'latin1')
  locator.writeBigUInt64LE(100n, 8)
  const end = Buffer.alloc(22)
  end.write('PK\x05\x06', 'latin1')
  end.fill(0xff, 8, 20)
  return Buffer.concat([Buffer.alloc(100), directory, locator, end])
}
