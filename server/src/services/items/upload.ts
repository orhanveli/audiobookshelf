import { eq, inArray } from 'drizzle-orm'
import { STATUS_CODES } from 'node:http'
import { lstat, mkdir, open, readdir, rm, rmdir, unlink } from 'node:fs/promises'
import { basename, dirname, extname, join, posix, relative } from 'node:path'
import { checkCanAccessLibraryItem, canDelete, canUpdate, canUpload } from '../../auth/item-access'
import { canAccessLibrary } from '../../auth/library-access'
import type { Db } from '../../db'
import { libraryItems, type UserRow } from '../../db/schema'
import { logger } from '../../lib/logger'
import type { LibraryItemService } from '../library-items'
import type { LibraryService } from '../libraries'

/** What the handler needs of an uploaded file (`receiveUpload`'s `UploadedFile`). */
export interface UploadFile {
  name: string
  mv(dest: string): Promise<void>
}

/** How the route answers, in legacy's response forms. */
export type UploadResult =
  | { kind: 'status'; status: 200 | 400 | 403 | 404 | 409 | 500 } // res.sendStatus
  | { kind: 'html'; status: 400 | 404; message: string } // res.status(n).send(text)
  | { kind: 'text'; status: number; message: string } // res.type('text/plain'), res.status(n).send(text)
  | { kind: 'json'; status: number; body: Record<string, unknown> }

// Legacy `utils/uploadPath.js`.
const UPLOAD_ERROR_CODE = { pathExists: 'UPLOAD_PATH_EXISTS', libraryItemExists: 'UPLOAD_LIBRARY_ITEM_EXISTS', duplicateFileName: 'UPLOAD_DUPLICATE_FILENAME', folderNotWritable: 'UPLOAD_FOLDER_NOT_WRITABLE' }
const UPLOAD_PATH_EXISTS_MESSAGE = 'File already exists'
const UPLOAD_LIBRARY_ITEM_EXISTS_PREFIX = 'Library item exists: '
const UPLOAD_DUPLICATE_FILENAME_MESSAGE = 'Duplicate file name in upload'
const UPLOAD_FOLDER_NOT_WRITABLE_MESSAGE = 'Cannot write to this library folder'
const UPLOAD_INVALID_PATH_MESSAGE = 'Invalid upload path'
const UPLOAD_INVALID_FILENAME_MESSAGE = 'Invalid file name'
const UPLOAD_FORBIDDEN_MESSAGE = 'Forbidden'
const PLAIN_TEXT_UPLOAD_ERRORS = [UPLOAD_INVALID_PATH_MESSAGE, UPLOAD_INVALID_FILENAME_MESSAGE]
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

const errorCode = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | null)?.code

/** Legacy `notWritableUploadError`: permission errors from mkdir or move, null for anything else. */
function notWritableUploadError(error: unknown): UploadError | null {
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
  const extByteLength = Buffer.byteLength(ext, 'utf16le')
  const basenameByteLength = Buffer.byteLength(base, 'utf16le')
  if (basenameByteLength + extByteLength > MAX_FILENAME_BYTES) {
    logger.debug(`[fileUtils] Filename "${original}" is too long (${basenameByteLength + extByteLength} bytes), trimming basename to ${MAX_FILENAME_BYTES - extByteLength} bytes.`)
    const maxBytesForBasename = MAX_FILENAME_BYTES - extByteLength
    let totalBytes = 0
    let trimmed = ''
    for (const char of base) {
      totalBytes += Buffer.byteLength(char, 'utf16le')
      if (totalBytes > maxBytesForBasename) break
      trimmed += char
    }
    sanitized = trimmed.trim() + ext
  }
  if (original !== sanitized) logger.debug(`[fileUtils] Sanitized filename "${original}" to "${sanitized}" (${Buffer.byteLength(sanitized, 'utf16le')} bytes)`)
  return sanitized
}

/** Legacy `parentLibraryItemPaths` (issue #4146): at most two levels above the upload directory. */
function parentLibraryItemPaths(folderPath: string, outputDirectory: string): string[] {
  const rel = relative(folderPath, outputDirectory)
  if (!rel || rel === '.' || rel === '..' || rel.startsWith('../') || !rel.includes('/')) return []
  const parent = posix.dirname(rel)
  const paths = [join(folderPath, parent)]
  if (parent.includes('/')) paths.push(join(folderPath, posix.dirname(parent)))
  return paths
}

/** Legacy `MiscController.handleUpload` and the `uploadPath` helpers it calls. */
export class UploadService {
  private readonly db: Db
  private readonly libraries: LibraryService
  private readonly libraryItems: LibraryItemService

  constructor(deps: { db: Db; libraries: LibraryService; libraryItems: LibraryItemService }) {
    this.db = deps.db
    this.libraries = deps.libraries
    this.libraryItems = deps.libraryItems
  }

  /**
   * `MiscController.js:38-151`. `files` is every uploaded file in arrival order (legacy flattens `req.files`), `fields` the
   * multipart fields (`req.body`). Legacy's path match is plain equality off Windows and macOS (`libraryItemPathWhere`), the Linux one.
   */
  async handleUpload(user: UserRow, fields: Record<string, unknown>, files: UploadFile[]): Promise<UploadResult> {
    if (!canUpload(user)) {
      logger.warn(`User "${user.username}" attempted to upload without permission`)
      return { kind: 'status', status: 403 }
    }
    if (!files.length) {
      logger.error('Invalid request, no files')
      return { kind: 'status', status: 400 }
    }
    let { title, author, series } = fields
    const { folder: folderId, library: libraryId } = fields
    if (!libraryId || !folderId || typeof libraryId !== 'string' || typeof folderId !== 'string' || !title || typeof title !== 'string') {
      return { kind: 'html', status: 400, message: 'Invalid request body' }
    }
    const overwrite = fields.overwrite === true || fields.overwrite === 'true' || fields.overwrite === '1'
    if (overwrite && (!canUpdate(user) || !canDelete(user))) {
      logger.warn(`[MiscController] User "${user.username}" attempted to upload with overwrite without permission`)
      return { kind: 'status', status: 403 }
    }
    if (!series || typeof series !== 'string') series = null
    if (!author || typeof author !== 'string') author = null

    const filenames = files.map((file) => sanitizeFilename(file.name))
    const respond = (error: unknown): UploadResult => {
      if (error instanceof UploadError) {
        logger.warn(`[MiscController] User "${user.username}" upload failed (${error.statusCode}): ${error.message}`)
        if (error.body) return { kind: 'json', status: error.statusCode, body: error.body }
        const message = PLAIN_TEXT_UPLOAD_ERRORS.find((known) => known === error.message)
        // res.type('text/plain') then sendStatus: the status text, also text/plain
        return { kind: 'text', status: error.statusCode, message: message ?? (STATUS_CODES[error.statusCode] || String(error.statusCode)) }
      }
      return { kind: 'status', status: 500 }
    }

    let outputDirectory: string | undefined
    let firstCreated: string | null = null
    let createdOutputDirectory = true
    let existingFiles = new Set<string>()
    try {
      const library = await this.libraries.findByIdWithFolders(libraryId)
      if (!library) return { kind: 'html', status: 404, message: 'Library not found' }
      if (!canAccessLibrary(user, library.id)) {
        logger.error(`[MiscController] User "${user.username}" attempting to upload to library "${library.id}" without access`)
        return { kind: 'status', status: 403 }
      }
      const folder = library.folders.find((fold) => fold.id === folderId)
      if (!folder) return { kind: 'html', status: 404, message: 'Folder not found' }

      // Podcasts are one folder deep; a title that sanitizes to nothing must not fall through to the author or library folder.
      const sanitizedTitle = sanitizeFilename(title)
      if (!sanitizedTitle) return { kind: 'html', status: 400, message: 'Invalid upload path' }
      const parentParts = library.mediaType === 'podcast' ? [] : [author, series].map((part) => sanitizeFilename(part)).filter((part): part is string => !!part)
      outputDirectory = join(folder.path!, ...parentParts, sanitizedTitle)

      const destination = await this.assertUploadDestination(folder.path!, outputDirectory, filenames, user, overwrite)
      createdOutputDirectory = !destination.directoryExists
      existingFiles = destination.existingFiles
      if (createdOutputDirectory) firstCreated = await createUploadDirectory(outputDirectory)
    } catch (error) {
      if (!(error instanceof UploadError)) logger.error('[MiscController] Failed to upload', outputDirectory, error)
      return respond(error)
    }

    const createdFiles: string[] = []
    try {
      logger.info(`Uploading ${files.length} files to`, outputDirectory)
      for (let i = 0; i < files.length; i++) {
        const targetPath = join(outputDirectory, filenames[i] as string)
        if (!overwrite) {
          await reserveUploadFile(targetPath)
          createdFiles.push(targetPath)
        } else if (!existingFiles.has(filenames[i] as string)) {
          createdFiles.push(targetPath)
        }
        await files[i]!.mv(targetPath)
      }
      return { kind: 'status', status: 200 }
    } catch (error) {
      if (!(error instanceof UploadError)) logger.error('[MiscController] Failed to upload', outputDirectory, error)
      await rollbackFailedUpload(outputDirectory, firstCreated, createdOutputDirectory, createdFiles)
      if (error instanceof UploadError) return respond(error)
      const notWritable = notWritableUploadError(error)
      if (notWritable) return respond(notWritable)
      return { kind: 'status', status: 500 }
    }
  }

  /** Legacy `assertUploadDestination`: throws an `UploadError` when this upload must not be written. */
  private async assertUploadDestination(folderPath: string, outputDirectory: string, filenames: Array<string | false>, user: UserRow, overwrite: boolean): Promise<{ directoryExists: boolean; existingFiles: Set<string> }> {
    // The library folder itself is not a valid item directory, even when every name sanitized away.
    if (!isStrictSubPath(folderPath, outputDirectory)) throw new UploadError(400, UPLOAD_INVALID_PATH_MESSAGE)

    const seen = new Set<string>()
    for (const name of filenames) {
      if (!name) throw new UploadError(400, UPLOAD_INVALID_FILENAME_MESSAGE)
      const key = name.toLowerCase()
      if (seen.has(key)) throw new UploadError(409, UPLOAD_DUPLICATE_FILENAME_MESSAGE, UPLOAD_ERROR_CODE.duplicateFileName)
      seen.add(key)
    }

    const parentPaths = parentLibraryItemPaths(folderPath, outputDirectory)
    const parent = parentPaths.length ? (await this.db.select({ title: libraryItems.title }).from(libraryItems).where(inArray(libraryItems.path, parentPaths)).limit(1))[0] : undefined
    if (parent) {
      const libraryItemTitle = parent.title || ''
      throw new UploadError(409, `${UPLOAD_LIBRARY_ITEM_EXISTS_PREFIX}${libraryItemTitle}`, UPLOAD_ERROR_CODE.libraryItemExists, { libraryItemTitle })
    }

    let dirStat: Awaited<ReturnType<typeof lstat>> | null = null
    try {
      dirStat = await lstat(outputDirectory)
    } catch (error) {
      if (errorCode(error) === 'ENOTDIR') throw new UploadError(409, UPLOAD_PATH_EXISTS_MESSAGE, UPLOAD_ERROR_CODE.pathExists)
      if (errorCode(error) !== 'ENOENT') throw notWritableUploadError(error) ?? error
    }
    if (!dirStat) return { directoryExists: false, existingFiles: new Set() }
    if (!dirStat.isDirectory()) throw new UploadError(409, UPLOAD_PATH_EXISTS_MESSAGE, UPLOAD_ERROR_CODE.pathExists)
    if (!canUpdate(user)) throw new UploadError(403, UPLOAD_FORBIDDEN_MESSAGE)

    const existingId = (await this.db.select({ id: libraryItems.id }).from(libraryItems).where(eq(libraryItems.path, outputDirectory)).limit(1))[0]?.id
    const existingLibraryItem = existingId ? await this.libraryItems.getExpandedById(existingId) : null
    if (existingLibraryItem && !checkCanAccessLibraryItem(user, existingLibraryItem)) throw new UploadError(403, UPLOAD_FORBIDDEN_MESSAGE)

    const existingFiles = new Set<string>()
    for (const name of filenames as string[]) {
      let targetStat: Awaited<ReturnType<typeof lstat>>
      try {
        targetStat = await lstat(join(outputDirectory, name))
      } catch (error) {
        if (errorCode(error) === 'ENOENT') continue
        throw notWritableUploadError(error) ?? error
      }
      if (targetStat.isDirectory() || targetStat.isSymbolicLink() || !overwrite) throw new UploadError(409, UPLOAD_PATH_EXISTS_MESSAGE, UPLOAD_ERROR_CODE.pathExists)
      existingFiles.add(name)
    }
    return { directoryExists: true, existingFiles }
  }
}

/** Legacy `createUploadDirectory`: the first parent this call created, or null. The leaf mkdir is not recursive. */
async function createUploadDirectory(outputDirectory: string): Promise<string | null> {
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
async function removeEmptyCreatedDirectories(deepest: string, firstCreated: string | null): Promise<void> {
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
async function reserveUploadFile(targetPath: string): Promise<void> {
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
async function rollbackFailedUpload(outputDirectory: string, firstCreated: string | null, createdOutputDirectory: boolean, createdFiles: string[]): Promise<void> {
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
