import { eq, inArray } from 'drizzle-orm'
import { STATUS_CODES } from 'node:http'
import { lstat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { checkCanAccessLibraryItem, canDelete, canUpdate, canUpload } from '../../auth/item-access'
import { canAccessLibrary } from '../../auth/library-access'
import type { Db } from '../../db'
import { libraryItems, type UserRow } from '../../db/schema'
import { moveFile } from '../../lib/file-ops'
import { logger } from '../../lib/logger'
import { removePartials, withPartial } from '../../lib/partial-files'
import {
  createUploadDirectory,
  errorCode,
  isStrictSubPath,
  libraryItemContainingUpload,
  notWritableUploadError,
  PLAIN_TEXT_UPLOAD_ERRORS,
  removeEmptyCreatedDirectories,
  reserveUploadFile,
  sanitizeFilename,
  UPLOAD_DUPLICATE_FILENAME_MESSAGE,
  UPLOAD_ERROR_CODE,
  UPLOAD_FORBIDDEN_MESSAGE,
  UPLOAD_INVALID_FILENAME_MESSAGE,
  UPLOAD_INVALID_PATH_MESSAGE,
  UPLOAD_LIBRARY_ITEM_EXISTS_PREFIX,
  UPLOAD_PATH_EXISTS_MESSAGE,
  UploadError
} from '../../lib/upload-path'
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

/** The uploads that are running into one folder. */
interface RunningUploads {
  count: number
  /** The folder and the first of its parents that they had to make. */
  made: [folder: string, firstCreated: string][]
  publishing: Promise<unknown>
}

/** Legacy `MiscController.handleUpload` and the `uploadPath` helpers it calls. */
export class UploadService {
  private readonly db: Db
  private readonly libraries: LibraryService
  private readonly libraryItems: LibraryItemService
  /** By output folder in lower case: the mount may be case-insensitive. */
  private readonly running = new Map<string, RunningUploads>()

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
    let createdOutputDirectory = true
    let running: RunningUploads | undefined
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

      running = this.enter(outputDirectory)
      createdOutputDirectory = !(await this.assertUploadDestination(folder.path!, outputDirectory, filenames, user, overwrite))
      if (createdOutputDirectory) running.made.push([outputDirectory, (await createUploadDirectory(outputDirectory)) ?? outputDirectory])
    } catch (error) {
      if (running) await this.leave(outputDirectory!, running)
      if (!(error instanceof UploadError)) logger.error('[MiscController] Failed to upload', outputDirectory, error)
      return respond(error)
    }

    try {
      logger.info(`Uploading ${files.length} files to`, outputDirectory)
      if (!createdOutputDirectory) await removePartials(outputDirectory)
      /** Copies the files that are not in `partials` yet. Nothing has its final name before the slow part has ended. */
      const store = async (dir: string, partials: string[]): Promise<void> => {
        const file = files[partials.length]
        if (!file) return this.publish(running, partials.map((partial, i) => ({ partial, target: join(dir, filenames[i] as string) })), overwrite)
        await withPartial(dir, async (partial) => {
          await file.mv(partial)
          await store(dir, [...partials, partial])
        })
      }
      await store(outputDirectory, [])
      return { kind: 'status', status: 200 }
    } catch (error) {
      if (!(error instanceof UploadError)) logger.error('[MiscController] Failed to upload', outputDirectory, error)
      if (error instanceof UploadError) return respond(error)
      const notWritable = notWritableUploadError(error)
      if (notWritable) return respond(notWritable)
      return { kind: 'status', status: 500 }
    } finally {
      await this.leave(outputDirectory, running)
    }
  }

  private enter(outputDirectory: string): RunningUploads {
    const key = outputDirectory.toLowerCase()
    const running = this.running.get(key) ?? { count: 0, made: [], publishing: Promise.resolve() }
    running.count++
    this.running.set(key, running)
    return running
  }

  /** The last upload to leave removes the folders that were made for nothing: before that, another one may still need them. */
  private async leave(outputDirectory: string, running: RunningUploads): Promise<void> {
    if (--running.count) return
    this.running.delete(outputDirectory.toLowerCase())
    for (const [folder, firstCreated] of running.made) await removeEmptyCreatedDirectories(folder, firstCreated)
  }

  /**
   * Gives the copied files their names, all or none: after a failure the new ones are removed. One upload into a folder at a time, so what
   * is removed is never a file that another upload has put under the same name. A file that was overwritten stays overwritten, as in legacy.
   */
  private publish(running: RunningUploads, files: { partial: string; target: string }[], overwrite: boolean): Promise<void> {
    const run = running.publishing.then(async () => {
      const created: string[] = []
      try {
        for (const { partial, target } of files) {
          if (!overwrite) await reserveUploadFile(target)
          const existed = overwrite && (await lstat(target).then(() => true, (error) => errorCode(error) !== 'ENOENT'))
          if (!existed) created.push(target)
          await moveFile(partial, target)
        }
      } catch (error) {
        for (const path of created) {
          await unlink(path).catch((unlinkError) => {
            if (errorCode(unlinkError) !== 'ENOENT') logger.error('[MiscController] Failed to remove partial upload file', path, unlinkError)
          })
        }
        throw error
      }
    })
    running.publishing = run.catch(() => {})
    return run
  }

  /** Legacy `assertUploadDestination`: throws an `UploadError` when this upload must not be written. Tells whether the directory exists. */
  private async assertUploadDestination(folderPath: string, outputDirectory: string, filenames: Array<string | false>, user: UserRow, overwrite: boolean): Promise<boolean> {
    // The library folder itself is not a valid item directory, even when every name sanitized away.
    if (!isStrictSubPath(folderPath, outputDirectory)) throw new UploadError(400, UPLOAD_INVALID_PATH_MESSAGE)

    const seen = new Set<string>()
    for (const name of filenames) {
      if (!name) throw new UploadError(400, UPLOAD_INVALID_FILENAME_MESSAGE)
      const key = name.toLowerCase()
      if (seen.has(key)) throw new UploadError(409, UPLOAD_DUPLICATE_FILENAME_MESSAGE, UPLOAD_ERROR_CODE.duplicateFileName)
      seen.add(key)
    }

    const parent = await libraryItemContainingUpload(folderPath, outputDirectory, async (paths) => (await this.db.select({ title: libraryItems.title }).from(libraryItems).where(inArray(libraryItems.path, paths)).limit(1))[0])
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
    if (!dirStat) return false
    if (!dirStat.isDirectory()) throw new UploadError(409, UPLOAD_PATH_EXISTS_MESSAGE, UPLOAD_ERROR_CODE.pathExists)
    if (!canUpdate(user)) throw new UploadError(403, UPLOAD_FORBIDDEN_MESSAGE)

    const existingId = (await this.db.select({ id: libraryItems.id }).from(libraryItems).where(eq(libraryItems.path, outputDirectory)).limit(1))[0]?.id
    const existingLibraryItem = existingId ? await this.libraryItems.getExpandedById(existingId) : null
    if (existingLibraryItem && !checkCanAccessLibraryItem(user, existingLibraryItem)) throw new UploadError(403, UPLOAD_FORBIDDEN_MESSAGE)

    for (const name of filenames as string[]) {
      let targetStat: Awaited<ReturnType<typeof lstat>>
      try {
        targetStat = await lstat(join(outputDirectory, name))
      } catch (error) {
        if (errorCode(error) === 'ENOENT') continue
        throw notWritableUploadError(error) ?? error
      }
      if (targetStat.isDirectory() || targetStat.isSymbolicLink() || !overwrite) throw new UploadError(409, UPLOAD_PATH_EXISTS_MESSAGE, UPLOAD_ERROR_CODE.pathExists)
    }
    return true
  }
}
