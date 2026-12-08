import { readlinkSync, type Dirent, type Stats } from 'node:fs'
import { lstat, readdir } from 'node:fs/promises'
import { dirname, extname, join, relative, resolve } from 'node:path'
import type { Context } from 'hono'
import type { AppEnv } from '../app'
import { logger } from '../lib/logger'
import { mimeTypeOf } from '../lib/mime'
import { contentDisposition } from './content-disposition'
import { disableIdleTimeout } from './send-file'

export type ZipEntry = { path: string; name: string } | { dir: string; name: string }

// Constants of legacy/server/libs/archiver/compress-commons (zip-archive-output-stream.js, constants.js).
const ZIP64_MAGIC = 0xffffffff
const ZIP64_MAGIC_SHORT = 0xffff
const VERSION_MADE_BY = (3 << 8) | 45 // platform UNIX, version 45
const MIN_VERSION_INITIAL = 10
const MIN_VERSION_DATA_DESCRIPTOR = 20
const MIN_VERSION_ZIP64 = 45
const S_IFDIR = 0o040000
const S_IFREG = 0o100000
const S_IFLNK = 0o120000
const S_DOS_D = 16
const S_DOS_A = 32
const FLAG_DESCRIPTOR = 1 << 3
const FLAG_UTF8 = 1 << 11

const u16 = (n: number) => Buffer.from([n & 0xff, (n >>> 8) & 0xff])
const u32 = (n: number) => {
  const b = Buffer.alloc(4)
  b.writeUInt32LE((n & 0xffffffff) >>> 0)
  return b
}
const u64 = (n: number) => {
  const b = Buffer.alloc(8)
  b.writeUInt32LE(n % 0x100000000, 0)
  b.writeUInt32LE((n / 0x100000000) | 0, 4)
  return b
}

// compress-commons util.dateToDos, in UTC (archiver's default, no forceLocalTime)
function dosTime(date: Date): number {
  const year = date.getUTCFullYear()
  if (year < 1980) return 2162688
  if (year >= 2044) return 2141175677
  return (
    (((year - 1980) << 25) | ((date.getUTCMonth() + 1) << 21) | (date.getUTCDate() << 16) | (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | (date.getUTCSeconds() / 2)) >>> 0
  )
}

// normalize-path (stripTrailing false) + archiver's sanitizePath: backslashes are separators, no drive prefix, no leading "/" or "../"
function sanitizePath(path: string): string {
  const normalized = path === '\\' || path === '/' ? '/' : path.length <= 1 ? path : path.split(/[/\\]+/).join('/')
  return normalized.replace(/^\w+:/, '').replace(/^(\.\.\/|\/)+/, '')
}

interface Item {
  /** Absolute path on disk. */
  source: string
  /** Name inside the zip, before sanitising. */
  name: string
  stats: Stats
}

/**
 * readdir-glob as archiver's `directory(dir, prefix)` drives it: depth first, a directory's entry before its children, in name order (legacy: the file system's `readdir` order),
 * hidden files included, a symlink is an entry of its own (never followed). The directory itself is not an entry.
 */
async function* walk(dir: string, prefix: string, rel = ''): AsyncGenerator<Item> {
  let children: Dirent[]
  try {
    children = await readdir(join(dir, rel), { withFileTypes: true })
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOTDIR' || code === 'ENOENT' || code === 'ENAMETOOLONG') return
    throw error
  }
  // readdir order is the file system's; sorting by name makes the zip reproducible (it is what Node returns on APFS, where legacy was checked)
  for (const entry of children.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const relativePath = rel ? `${rel}/${entry.name}` : entry.name
    const source = join(dir, relativePath)
    const stats = await lstat(source).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        logger.warn(`[DownloadManager] Archiver warning: ${error.message}`)
        return null
      }
      throw error
    })
    if (!stats) continue
    yield { source, name: prefix ? `${prefix}/${relativePath}` : relativePath, stats }
    if (entry.isDirectory()) yield* walk(dir, prefix, relativePath)
  }
}

async function* items(entries: ZipEntry[]): AsyncGenerator<Item> {
  for (const entry of entries) {
    if ('dir' in entry) {
      yield* walk(entry.dir, entry.name)
    } else {
      const stats = await lstat(entry.path).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') {
          logger.warn(`[DownloadManager] Archiver warning: ${error.message}`)
          return null
        }
        throw error
      })
      if (stats) yield { source: entry.path, name: entry.name, stats }
    }
  }
}

interface Written {
  name: Buffer
  flags: number
  version: number
  time: number
  crc: number
  size: number
  mode: number
  isDir: boolean
  offset: number
}

/** The bytes of a stored (level 0) zip, as legacy's archiver writes them: same headers, flags, attributes and order, ZIP64 beyond 4 GiB / 65535 entries. */
async function* zipBytes(entries: ZipEntry[], written: { bytes: number }): AsyncGenerator<Uint8Array> {
  const central: Written[] = []
  const emit = (...chunks: Uint8Array[]) => chunks.map((chunk) => (written.bytes += chunk.length, chunk))

  for await (const item of items(entries)) {
    const { stats } = item
    const isDir = stats.isDirectory()
    const isLink = stats.isSymbolicLink()
    if (!stats.isFile() && !isDir && !isLink) {
      logger.warn(`[DownloadManager] Archiver warning: entry not supported: ${item.source}`)
      continue
    }
    const sanitized = sanitizePath(item.name)
    const nameString = isDir && !sanitized.endsWith('/') ? `${sanitized}/` : sanitized
    const nameBytes = Buffer.from(nameString)
    const flagsUtf8 = Buffer.byteLength(nameString) !== nameString.length ? FLAG_UTF8 : 0
    let mode = stats.mode & 4095
    if (isLink) mode |= S_IFLNK
    mode |= isDir ? S_IFDIR : S_IFREG
    const entry: Written = {
      name: nameBytes,
      flags: flagsUtf8,
      version: MIN_VERSION_INITIAL,
      time: dosTime(stats.mtime),
      crc: 0,
      size: 0,
      mode,
      isDir,
      offset: written.bytes
    }
    const localHeader = (flags: number, version: number, crc: number, size: number) =>
      Buffer.concat([u32(0x04034b50), u16(version), u16(flags), u16(0), u32(entry.time), u32(crc), u32(size), u32(size), u16(nameBytes.length), u16(0), nameBytes])

    if (stats.isFile()) {
      // streamed: sizes follow in a data descriptor
      entry.flags |= FLAG_DESCRIPTOR
      entry.version = MIN_VERSION_DATA_DESCRIPTOR
      yield* emit(localHeader(entry.flags, entry.version, 0, 0))
      let crc = 0
      for await (const chunk of Bun.file(item.source).stream()) {
        crc = Bun.hash.crc32(chunk, crc)
        entry.size += chunk.length
        yield* emit(chunk)
      }
      entry.crc = crc
      yield* emit(
        entry.size > ZIP64_MAGIC
          ? Buffer.concat([u32(0x08074b50), u32(crc), u64(entry.size), u64(entry.size)])
          : Buffer.concat([u32(0x08074b50), u32(crc), u32(entry.size), u32(entry.size)])
      )
    } else {
      // directory (no data) or symlink (the link target as data), written in one piece
      const data = isLink ? Buffer.from(relative(dirname(item.source), resolve(dirname(item.source), readlinkSync(item.source)))) : Buffer.alloc(0)
      entry.size = data.length
      entry.crc = data.length ? Bun.hash.crc32(data) : 0
      yield* emit(localHeader(entry.flags, entry.version, entry.crc, entry.size), data)
    }
    central.push(entry)
  }

  const centralOffset = written.bytes
  for (const e of central) {
    const zip64 = e.size > ZIP64_MAGIC || e.offset > ZIP64_MAGIC
    const extra = zip64 ? Buffer.concat([u16(1), u16(24), u64(e.size), u64(e.size), u64(e.offset)]) : Buffer.alloc(0)
    const size = zip64 ? ZIP64_MAGIC : e.size
    yield* emit(
      Buffer.concat([
        u32(0x02014b50), u16(VERSION_MADE_BY), u16(zip64 ? MIN_VERSION_ZIP64 : e.version), u16(e.flags), u16(0), u32(e.time), u32(e.crc), u32(size), u32(size),
        u16(e.name.length), u16(extra.length), u16(0), u16(0), u16(0),
        u32(((e.mode << 16) | (e.isDir ? S_DOS_D : S_DOS_A)) >>> 0),
        u32(e.offset > ZIP64_MAGIC ? ZIP64_MAGIC : e.offset), e.name, extra
      ])
    )
  }
  const centralLength = written.bytes - centralOffset
  const isZip64 = central.length > ZIP64_MAGIC_SHORT || centralLength > ZIP64_MAGIC || centralOffset > ZIP64_MAGIC
  if (isZip64) {
    yield* emit(
      Buffer.concat([
        u32(0x06064b50), u64(44), u16(MIN_VERSION_ZIP64), u16(MIN_VERSION_ZIP64), u32(0), u32(0), u64(central.length), u64(central.length), u64(centralLength), u64(centralOffset),
        u32(0x07064b50), u32(0), u64(centralOffset + centralLength), u32(1)
      ])
    )
  }
  const records = isZip64 ? ZIP64_MAGIC_SHORT : central.length
  yield* emit(Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(records), u16(records), u32(isZip64 ? ZIP64_MAGIC : centralLength), u32(isZip64 ? ZIP64_MAGIC : centralOffset), u16(0)]))
}

/**
 * Legacy `zipHelpers.zipDirectoryPipe` / `zipDirectoriesPipe` (archiver, zlib level 0, `res.attachment(filename)`): a streamed zip attachment, no
 * Content-Length, no ETag. An entry is `{ path, name }` (one file) or `{ dir, name }` (a directory's contents under `name/`; `''` puts them at the
 * root, as `zipDirectoryPipe`). Entries are written in the order given; legacy's archiver runs several directories concurrently, so across entries
 * its order varies from run to run. A file that disappears is skipped with a warning, as in legacy.
 */
export function zipResponse(c: Context<AppEnv>, filename: string, entries: ZipEntry[]): Response {
  disableIdleTimeout(c)
  c.set('skipEtag', true)
  const written = { bytes: 0 }
  const source = zipBytes(entries, written)
  const stream = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const { value, done } = await source.next()
          if (done) {
            logger.info(`${written.bytes} total bytes`)
            controller.close()
          } else {
            controller.enqueue(value)
          }
        } catch (error) {
          logger.error(`[DownloadManager] Archiver error: ${(error as Error).message}`)
          controller.error(error)
        }
      },
      async cancel() {
        await source.return(undefined)
        logger.info(`${written.bytes} total bytes`)
      }
    },
    { highWaterMark: 0 }
  )
  return c.body(stream, 200, {
    'content-type': mimeTypeOf(extname(filename)),
    'content-disposition': contentDisposition(filename)
  })
}
