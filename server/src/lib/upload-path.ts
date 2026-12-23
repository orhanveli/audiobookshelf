import { access, lstat, mkdir, open, readdir, rm, rmdir, unlink } from 'node:fs/promises'
import { basename, dirname, extname, join, posix, relative } from 'node:path'
import { logger } from './logger'

// Legacy `utils/uploadPath.js` and the `fileUtils` path helpers it uses: no database, no services (A2 upload, A8).
export const UPLOAD_ERROR_CODE = { pathExists: 'UPLOAD_PATH_EXISTS', libraryItemExists: 'UPLOAD_LIBRARY_ITEM_EXISTS', duplicateFileName: 'UPLOAD_DUPLICATE_FILENAME', folderNotWritable: 'UPLOAD_FOLDER_NOT_WRITABLE' }
export const UPLOAD_PATH_EXISTS_MESSAGE = 'File already exists'
export const UPLOAD_LIBRARY_ITEM_EXISTS_PREFIX = 'Library item exists: '
export const UPLOAD_DUPLICATE_FILENAME_MESSAGE = 'Duplicate file name in upload'
export const UPLOAD_FOLDER_NOT_WRITABLE_MESSAGE = 'Cannot write to this library folder'
export const UPLOAD_INVALID_PATH_MESSAGE = 'Invalid upload path'
export const UPLOAD_INVALID_FILENAME_MESSAGE = 'Invalid file name'
export const UPLOAD_FORBIDDEN_MESSAGE = 'Forbidden'
export const PLAIN_TEXT_UPLOAD_ERRORS = [UPLOAD_INVALID_PATH_MESSAGE, UPLOAD_INVALID_FILENAME_MESSAGE]
const NOT_WRITABLE_CODES = ['EACCES', 'EPERM', 'EROFS']

/** Legacy `UploadError`: a code makes the response JSON `{ code, error, ...details }`, else the plain message. */
export class UploadError extends Error {
  readonly body: Record<string, unknown> | null
  constructor(
    readonly statusCode: number,
    message: string,
    code: string | null = null,
    details: Record<string, unknown> = {}
  ) {
    super(message)
    this.name = 'UploadError'
    this.body = code ? { code, error: message, ...details } : null
  }
}

export const errorCode = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | null)?.code

/** Legacy `notWritableUploadError`: permission errors from mkdir or move, null for anything else. */
export function notWritableUploadError(error: unknown): UploadError | null {
  const code = errorCode(error)
  if (!code || !NOT_WRITABLE_CODES.includes(code)) return null
  return new UploadError(403, UPLOAD_FOLDER_NOT_WRITABLE_MESSAGE, UPLOAD_ERROR_CODE.folderNotWritable)
}

/** Legacy `fileUtils.checkSubPath` on POSIX (Linux is the only deploy target; legacy's Windows branch is not ported). */
function checkSubPath(parentPath: string, childPath: string, allowSame: boolean): boolean {
  if (parentPath === childPath) return allowSame
  const relativePath = posix.relative(parentPath, childPath)
  if (relativePath === '') return allowSame
  return relativePath !== '..' && !relativePath.startsWith('../') && !posix.isAbsolute(relativePath)
}
export const isSameOrSubPath = (parentPath: string, childPath: string) => checkSubPath(parentPath, childPath, true)
export const isStrictSubPath = (parentPath: string, childPath: string) => checkSubPath(parentPath, childPath, false)

const MAX_FILENAME_BYTES = 255
/** Legacy counts UTF-16 bytes; Linux limits the UTF-8 bytes, which are more for e.g. Chinese (upstream #4121). A name must fit both. */
const filenameByteLength = (name: string) => Math.max(Buffer.byteLength(name, 'utf16le'), Buffer.byteLength(name))

/** `base` + `suffix`, with `base` cut at a whole character so that the name fits. */
export function fitFilename(base: string, suffix: string): string {
  if (filenameByteLength(base + suffix) <= MAX_FILENAME_BYTES) return base + suffix
  let trimmed = ''
  for (const char of base) {
    if (filenameByteLength(trimmed + char + suffix) > MAX_FILENAME_BYTES) break
    trimmed += char
  }
  return trimmed.trim() + suffix
}

/** Legacy `fileUtils.sanitizeFilename`: false for a non-string. */
export function sanitizeFilename(filename: unknown, colonReplacement = ' - '): string | false {
  if (typeof filename !== 'string') return false
  filename = filename.normalize('NFC')
  const original = filename as string
  let sanitized = original
    .replace(':', colonReplacement) // first colon only, as legacy
    .replace(/[\/\?<>\\:\*\|"]/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x1f\x80-\x9f]/g, '')
    .replace(/^\.+$/, '')
    .replace(/[\n\r]/g, '')
    .replace(/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i, '')
    .replace(/[\. ]+$/, '')
    .replace(/\s+/g, ' ')

  const ext = extname(sanitized)
  const base = basename(sanitized, ext)
  if (filenameByteLength(sanitized) > MAX_FILENAME_BYTES) {
    logger.debug(`[fileUtils] Filename "${original}" is too long (${filenameByteLength(sanitized)} bytes), trimming basename to ${MAX_FILENAME_BYTES - filenameByteLength(ext)} bytes.`)
    // A title such as `Vol. 1 <long>` has everything after its last dot as `ext`. When that leaves no room for any of `base`, the whole
    // name is cut, unless legacy answers a bare `ext` that Linux can write (a Latin name): that stays.
    const shortest = ([...base][0] ?? '') + ext
    const legacyAnswersExt = Buffer.byteLength(shortest, 'utf16le') > MAX_FILENAME_BYTES && Buffer.byteLength(ext) <= MAX_FILENAME_BYTES
    sanitized = Buffer.byteLength(shortest) > MAX_FILENAME_BYTES && !legacyAnswersExt ? fitFilename(sanitized, '') : fitFilename(base, ext)
  }
  if (original !== sanitized) logger.debug(`[fileUtils] Sanitized filename "${original}" to "${sanitized}" (${filenameByteLength(sanitized)} bytes)`)
  return sanitized
}

/** Legacy `parentLibraryItemPaths` (issue #4146): at most two levels above the upload directory. */
export function parentLibraryItemPaths(folderPath: string, outputDirectory: string): string[] {
  const rel = relative(folderPath, outputDirectory)
  if (!rel || rel === '.' || rel === '..' || rel.startsWith('../') || !rel.includes('/')) return []
  const parent = posix.dirname(rel)
  const paths = [join(folderPath, parent)]
  if (parent.includes('/')) paths.push(join(folderPath, posix.dirname(parent)))
  return paths
}

/** The caller's database lookup: a library item whose path is one of `paths` (legacy `libraryItemModel.findOne({ where: { path: paths } })`). */
export type FindLibraryItemByPaths = (paths: string[]) => Promise<{ title: string | null } | undefined>

/** Legacy `libraryItemContainingUpload`: a library item in a parent folder of the upload directory (issue #4146). */
export async function libraryItemContainingUpload(folderPath: string, outputDirectory: string, findItem: FindLibraryItemByPaths): Promise<{ title: string | null } | undefined> {
  const paths = parentLibraryItemPaths(folderPath, outputDirectory)
  return paths.length ? findItem(paths) : undefined
}

/**
 * Legacy `lookupUploadDirectory` (`checkUploadDirectory`), shared by the upload handler and `POST /api/filesystem/pathexists`:
 * the directory itself, then a library item in a parent folder. Throws an `UploadError` (400) when the directory leaves the
 * library folder.
 */
export async function lookupUploadDirectory(folderPath: string, outputDirectory: string, findItem: FindLibraryItemByPaths): Promise<{ exists: boolean; libraryItemTitle?: string }> {
  if (!isSameOrSubPath(folderPath, outputDirectory)) throw new UploadError(400, UPLOAD_INVALID_PATH_MESSAGE)
  const exists = await access(outputDirectory).then(
    () => true,
    () => false
  )
  if (exists) return { exists: true }
  const item = await libraryItemContainingUpload(folderPath, outputDirectory, findItem)
  return item ? { exists: true, libraryItemTitle: item.title || '' } : { exists: false }
}

/** Legacy `createUploadDirectory`: the first parent this call created, or null. The leaf mkdir is not recursive. */
export async function createUploadDirectory(outputDirectory: string): Promise<string | null> {
  let firstCreated: string | null = null
  try {
    firstCreated = (await mkdir(dirname(outputDirectory), { recursive: true })) || null
    await mkdir(outputDirectory)
  } catch (error) {
    if (firstCreated) await removeEmptyCreatedDirectories(dirname(outputDirectory), firstCreated)
    if (errorCode(error) === 'EEXIST' || errorCode(error) === 'ENOTDIR') throw new UploadError(409, UPLOAD_PATH_EXISTS_MESSAGE, UPLOAD_ERROR_CODE.pathExists)
    throw notWritableUploadError(error) ?? error
  }
  return firstCreated
}

/** Legacy `removeEmptyCreatedDirectories`: from `deepest` up through `firstCreated`, only while empty. */
export async function removeEmptyCreatedDirectories(deepest: string, firstCreated: string | null): Promise<void> {
  if (!firstCreated) return
  let current = deepest
  while (isSameOrSubPath(firstCreated, current)) {
    let names: string[]
    try {
      names = await readdir(current)
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return
      logger.error('[uploadPath] Failed to read upload directory during rollback', current, error)
      return
    }
    if (names.length) return
    try {
      await rmdir(current)
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') logger.error('[uploadPath] Failed to remove upload directory', current, error)
      return
    }
    current = dirname(current)
  }
}

/** Legacy `reserveUploadFile`: create the target exclusively so a concurrent upload cannot overwrite it. */
export async function reserveUploadFile(targetPath: string): Promise<void> {
  let handle: Awaited<ReturnType<typeof open>>
  try {
    handle = await open(targetPath, 'wx')
  } catch (error) {
    if (errorCode(error) === 'EEXIST' || errorCode(error) === 'EISDIR') throw new UploadError(409, UPLOAD_PATH_EXISTS_MESSAGE, UPLOAD_ERROR_CODE.pathExists)
    throw notWritableUploadError(error) ?? error
  }
  await handle.close()
}

/** Legacy `rollbackFailedUpload`: never touches directories or files that existed before this request. */
export async function rollbackFailedUpload(outputDirectory: string, firstCreated: string | null, createdOutputDirectory: boolean, createdFiles: string[]): Promise<void> {
  if (createdOutputDirectory) {
    try {
      await rm(outputDirectory, { recursive: true, force: true })
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') logger.error('[uploadPath] Failed to remove partial upload', outputDirectory, error)
    }
    await removeEmptyCreatedDirectories(dirname(outputDirectory), firstCreated)
    return
  }
  for (const filePath of createdFiles) {
    try {
      await unlink(filePath)
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') logger.error('[uploadPath] Failed to remove partial upload file', filePath, error)
    }
  }
}
