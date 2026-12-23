import busboy from 'busboy'
import { createReadStream, createWriteStream, type WriteStream } from 'node:fs'
import { copyFile, mkdir, readdir, lstat, rename, unlink } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'
import type { Context, MiddlewareHandler } from 'hono'
import type { AppEnv } from '../app'
import type { UploadedFile } from '../lib/http-types'
import { logger } from '../lib/logger'
import { disableIdleTimeout } from './send-file'
import { sendStatus } from './send-status'

export type { UploadedFile } from '../lib/http-types'

// express-fileupload's `isSafeFromPollution` on an object: every own name of Object.prototype is dropped (P2-R28).
const UNSAFE_KEYS = new Set(Object.getOwnPropertyNames(Object.prototype))
let tempCounter = 0

/** Closes a temp file, then removes it. Unlinking first is not enough: a file still being opened appears after the unlink, and an open one keeps its disk space. */
async function discard(out: WriteStream, path: string): Promise<void> {
  if (!out.closed) {
    await new Promise<void>((resolve) => {
      out.once('close', resolve)
      out.destroy()
    })
  }
  try {
    await unlink(path)
  } catch (error) {
    // ENOENT: an empty file input is already gone
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') logger.warn(`[FileUpload] Failed to remove upload temp file "${path}": ${(error as Error).message}`)
  }
}

/** express-fileupload's `moveFile`: when the rename fails, for any reason, the bytes go into `dest` in place. */
async function moveFile(src: string, dest: string): Promise<void> {
  try {
    await rename(src, dest)
  } catch {
    // Legacy always streams; `copyFile` is faster, but some network mounts refuse it (EPERM).
    await copyFile(src, dest).catch(() => pipeline(createReadStream(src), createWriteStream(dest)))
    await unlink(src)
  }
}

/**
 * Legacy `fileUploadParser` (express-fileupload with `useTempFiles`): streams each file part with busboy into `tmp-<n>-<ms>` in
 * `tmpDir`, nothing is buffered and there are no size limits. Field values are UTF-8; a field sent more than once becomes an
 * array, as express-fileupload's `buildFields` (whose `!instance[field]` test lets a later value replace an empty first one). A file part with no name and no bytes (an empty file input) is dropped.
 * `files[field]` is always an array (legacy: an object for one file). Handlers that stop early call `removeUploadTempFiles`;
 * whatever is left is swept at the next start. A failed upload (malformed or truncated body, client gone, disk full) rejects only
 * after its temp files are closed and removed.
 */
export async function receiveUpload(c: Context<AppEnv>, opts: { tmpDir: string }): Promise<{ fields: Record<string, string | string[]>; files: Record<string, UploadedFile[]> }> {
  disableIdleTimeout(c)
  const fields: Record<string, string | string[]> = Object.create(null)
  const files: Record<string, UploadedFile[]> = Object.create(null)
  const body = c.req.raw.body
  if (!body) return { fields, files }
  await mkdir(opts.tmpDir, { recursive: true })

  const parser = busboy({ headers: Object.fromEntries(c.req.raw.headers), defCharset: 'utf8', defParamCharset: 'utf8' })
  const writes: Promise<void>[] = []
  const created: { out: WriteStream; path: string }[] = []
  /** Rejects the parse below; set once it starts. After a failure, later parts are drained and not written. */
  let fail: ((error: unknown) => void) | undefined
  let failed = false

  parser.on('field', (name, value) => {
    if (UNSAFE_KEYS.has(name)) return
    const previous = fields[name]
    if (!previous) fields[name] = value
    else if (Array.isArray(previous)) previous.push(value)
    else fields[name] = [previous, value]
  })
  parser.on('file', (field, stream, info) => {
    stream.on('error', () => {}) // a truncated body errors the open part, a skipped one included; the parser reports the failure
    // express-fileupload ignores these field names; nothing may be written for them, or the file would outlive the request
    if (UNSAFE_KEYS.has(field) || failed) return void stream.resume()
    const tempFilePath = join(opts.tmpDir, `tmp-${(tempCounter = tempCounter >= 65536 ? 1 : tempCounter + 1)}-${Date.now()}`)
    const out = createWriteStream(tempFilePath)
    created.push({ out, path: tempFilePath })
    // pushed now, filled in at the end: `files[field]` keeps the order the parts arrived in
    // legacy names a nameless file like its temp file
    const name = info.filename ? info.filename.slice(0, 255) : basename(tempFilePath)
    const file: UploadedFile = { name, size: 0, mimetype: info.mimeType, tempFilePath, mv: (dest) => moveFile(tempFilePath, dest) }
    const list = (files[field] ??= [])
    list.push(file)
    stream.on('data', (chunk: Buffer) => (file.size += chunk.length))
    const written = new Promise<void>((resolve, reject) => {
      out.on('error', reject)
      out.on('finish', () => {
        if (!info.filename && file.size === 0) {
          // an empty file input: nothing was sent
          list.splice(list.indexOf(file), 1)
          if (!list.length) delete files[field]
          return void unlink(tempFilePath).then(resolve, resolve)
        }
        resolve()
      })
      stream.on('error', reject)
      stream.pipe(out)
    })
    // A failed write unpipes the part, so busboy would wait for it to drain and never close: drain it and fail the upload now.
    written.catch((error) => {
      failed = true
      stream.resume()
      fail?.(error)
    })
    writes.push(written)
  })

  const source = Readable.fromWeb(body as unknown as NodeReadableStream)
  try {
    await new Promise<void>((resolve, reject) => {
      fail = reject
      parser.on('error', reject)
      parser.on('close', resolve)
      source.on('error', reject).pipe(parser)
    })
    await Promise.all(writes)
  } catch (error) {
    source.unpipe(parser)
    source.resume() // the rest of the body is read and dropped, so the client gets the error response
    parser.destroy()
    await Promise.all(created.map(({ out, path }) => discard(out, path)))
    throw error
  }
  return { fields, files }
}

/** Deletes the temp files of an upload the handler did not move (already moved ones are skipped). */
export async function removeUploadTempFiles(files: Record<string, UploadedFile[]>): Promise<void> {
  await Promise.allSettled(Object.values(files).flat().map((file) => unlink(file.tempFilePath)))
}

/** Legacy `requireUploadPermission`: 403 before the body is read, so a user without `upload` writes nothing to disk. */
export const requireUploadPermission: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = c.get('user')
  if (!user?.permissions?.upload || !user.isActive) {
    logger.warn(`User "${user?.username || 'unknown'}" attempted to upload without permission`)
    return sendStatus(c, 403)
  }
  await next()
}

/** Legacy `sweepUploadTempFiles`: removes `tmp-*` files left in `tmpDir` by an interrupted upload (other names, such as comic extraction, stay). */
export async function sweepUploadTempFiles(tmpDir: string): Promise<void> {
  let names: string[]
  try {
    names = await readdir(tmpDir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') logger.warn(`[FileUpload] Failed to read upload temp directory "${tmpDir}": ${(error as Error).message}`)
    return
  }
  let removed = 0
  for (const name of names) {
    if (!name.startsWith('tmp-')) continue
    const fullPath = join(tmpDir, name)
    try {
      if (!(await lstat(fullPath)).isFile()) continue
      await unlink(fullPath)
      removed++
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      logger.warn(`[FileUpload] Failed to remove leftover upload temp file "${fullPath}": ${(error as Error).message}`)
    }
  }
  if (removed) logger.info(`[FileUpload] Removed ${removed} leftover upload temp file(s) from "${tmpDir}"`)
}
