import { extname, join } from 'node:path'
import { Hono, type Context } from 'hono'
import type { AppEnv } from '../../app'
import { canDownload } from '../../auth/item-access'
import type { AppDeps } from '../../deps'
import { json } from '../../http/json'
import { requireLibraryItem } from '../../http/library-item'
import { errorPage } from '../../http/not-found'
import { qsQuery } from '../../http/query'
import { sendFile, xAccelResponse, type SendFileError } from '../../http/send-file'
import { sendStatus } from '../../http/send-status'
import { receiveUpload, removeUploadTempFiles, requireUploadPermission, type UploadedFile } from '../../http/upload'
import { zipResponse } from '../../http/zip'
import { logger } from '../../lib/logger'
import { getAudioMimeTypeFromExtname } from '../../lib/mime'
import { downloadAudioMimeType, findEbookFile } from '../../services/items/files'
import type { UploadResult } from '../../services/items/upload'

const HTML = { 'content-type': 'text/html; charset=utf-8' }
const TEXT = { 'content-type': 'text/plain; charset=utf-8' }

// The "Downloaded ..." lines are logged when the response is handed over; legacy logs them once the stream has ended.

/**
 * Legacy `LibraryItemController.handleDownloadError`, the callback of `res.download` / `res.sendFile`: `res.status(404).send('File not found')`
 * for ENOENT, else `res.status(500).send('Download failed')`. The headers `send` had set stay, and `res.send` adds `charset=utf-8` to the
 * Content-Type already there (the route's audio type or send's) and an ETag when there is none, as for any `res.send`.
 * shortcut: the charset is appended, not merged into existing parameters; no type set here carries any.
 */
function downloadErrorResponse(c: Context<AppEnv>, error: SendFileError, presetType: string | null): Response {
  error.headers.forEach((value, key) => c.header(key, value))
  const type = error.headers.get('content-type') ?? presetType
  c.set('skipEtag', false)
  const [status, body] = error.code === 'ENOENT' ? ([404, 'File not found'] as const) : ([500, 'Download failed'] as const)
  return c.body(body, status, { 'content-type': type ? `${type}; charset=utf-8` : HTML['content-type'] })
}

const describeError = (error: SendFileError) => error.code ?? `HTTP ${error.status}`

/** express-fileupload's `isEligibleRequest`: only a multipart request with a body is parsed; anything else has no `req.files`. */
function isMultipartWithBody(c: Context<AppEnv>): boolean {
  const length = c.req.header('content-length')
  const hasBody = c.req.header('transfer-encoding') !== undefined || (length !== undefined && length !== '0')
  return hasBody && /^(multipart\/.+);(.*)$/i.test(c.req.header('content-type') ?? '')
}

function uploadResponse(c: Context<AppEnv>, result: UploadResult): Response {
  switch (result.kind) {
    case 'status':
      return sendStatus(c, result.status)
    case 'html':
      return c.body(result.message, result.status, HTML)
    case 'text':
      return c.body(result.message, result.status as 400, TEXT)
    case 'json':
      return json(c, result.body, result.status as 409)
  }
}

/** A2 items: `/items`, `/authors`, `/series`, `/cache`, `/upload` and the item files and covers. Pre-mounted in `routes/api/index.ts` (S4); the area adds its routes here. */
export function itemRoutes(deps: AppDeps): Hono<AppEnv> {
  return (
    new Hono<AppEnv>()
      .post('/items/batch/get', async (c) => {
        const result = await deps.areas.items.read.batchGet(c.get('user')!, c.get('body').libraryItemIds)
        if (!('status' in result)) return json(c, result)
        return result.message ? c.body(result.message, result.status, HTML) : sendStatus(c, result.status)
      })
      .get('/items/:id', requireLibraryItem, async (c) => {
        const { expanded, include, episode } = qsQuery(c)
        // Legacy calls `.split` on an array or object `include` and the rejected promise never answers (porting/items.md).
        if (include && typeof include !== 'string') return errorPage(c, 500, 'Internal Server Error')
        const query = { expanded, include: typeof include === 'string' ? include : undefined, episode }
        return json(c, await deps.areas.items.read.findOne(c.get('user')!, c.get('libraryItem')!, query))
      })
      // LibraryItemController.download: one file in the library folder root is sent as is, a folder is zipped.
      .get('/items/:id/download', requireLibraryItem, async (c) => {
        const user = c.get('user')!
        const item = c.get('libraryItem')!
        if (!canDownload(user)) {
          logger.warn(`User "${user.username}" attempted to download without permission`)
          return sendStatus(c, 403)
        }
        const title = item.media.title
        const itemPath = item.path!
        logger.info(`[LibraryItemController] User "${user.username}" requested download for item "${title}" at "${itemPath}"`)
        const downloaded = () => logger.info(`[LibraryItemController] Downloaded item "${title}" at "${itemPath}"`)
        if (!item.isFile) {
          const zip = zipResponse(c, `${title}.zip`, [{ dir: itemPath, name: '' }])
          downloaded()
          return zip
        }
        const audioMimeType = getAudioMimeTypeFromExtname(extname(itemPath))
        let failed = false
        const res = await sendFile(c, itemPath, {
          contentType: audioMimeType ?? undefined,
          download: item.relPath ?? '',
          onError: (error) => {
            failed = true
            logger.error(`[LibraryItemController] Download failed for item "${title}" at "${itemPath}"`, describeError(error))
            return downloadErrorResponse(c, error, audioMimeType)
          }
        })
        if (!failed) downloaded()
        return res
      })
      // LibraryItemController.getLibraryFile: res.sendFile without a callback, so errors are the finalhandler pages.
      .get('/items/:id/file/:fileid', requireLibraryItem, async (c) => {
        const path = c.get('libraryFile')!.metadata.path
        return xAccelResponse(c, path) ?? sendFile(c, path, { contentType: getAudioMimeTypeFromExtname(extname(path)) ?? undefined })
      })
      .get('/items/:id/file/:fileid/download', requireLibraryItem, async (c) => {
        const user = c.get('user')!
        const libraryFile = c.get('libraryFile')!
        const path = libraryFile.metadata.path
        if (!canDownload(user)) {
          logger.error(`[LibraryItemController] User "${user.username}" without download permission attempted to download file "${path}"`)
          return sendStatus(c, 403)
        }
        logger.info(`[LibraryItemController] User "${user.username}" requested download for item "${c.get('libraryItem')!.media.title}" file at "${path}"`)
        const accel = xAccelResponse(c, path)
        if (accel) return accel
        const audioMimeType = downloadAudioMimeType(getAudioMimeTypeFromExtname(extname(path)), c.req.header('user-agent'))
        let failed = false
        const res = await sendFile(c, path, {
          contentType: audioMimeType ?? undefined,
          download: libraryFile.metadata.filename,
          onError: (error) => {
            failed = true
            logger.error(`[LibraryItemController] Failed to download file "${path}"`, describeError(error))
            return downloadErrorResponse(c, error, audioMimeType)
          }
        })
        if (!failed) logger.info(`[LibraryItemController] Downloaded file "${path}"`)
        return res
      })
      .get('/items/:id/ebook/:fileid?', requireLibraryItem, async (c) => {
        const item = c.get('libraryItem')!
        const fileId = c.req.param('fileid')
        const lookup = findEbookFile(item, c.get('libraryFile'), fileId)
        if (!lookup.ok && lookup.status === 400) {
          logger.error(`[LibraryItemController] Invalid ebook file id "${fileId}"`)
          return c.body('Invalid ebook file id', 400, HTML)
        }
        if (!lookup.ok) {
          logger.error(`[LibraryItemController] No ebookFile for library item "${item.media.title}"`)
          return sendStatus(c, 404)
        }
        const path = lookup.file.metadata.path
        logger.info(`[LibraryItemController] User "${c.get('user')!.username}" requested download for item "${item.media.title}" ebook at "${path}"`)
        const accel = xAccelResponse(c, path)
        if (accel) return accel
        let failed = false
        const res = await sendFile(c, path, {
          onError: (error) => {
            failed = true
            logger.error(`[LibraryItemController] Failed to download ebook file "${path}"`, describeError(error))
            return downloadErrorResponse(c, error, null)
          }
        })
        if (!failed) logger.info(`[LibraryItemController] Downloaded ebook file "${path}"`)
        return res
      })
      // MiscController.handleUpload, behind requireUploadPermission so a user without `upload` writes nothing to disk.
      .post('/upload', requireUploadPermission, async (c) => {
        let upload: { fields: Record<string, string>; files: Record<string, UploadedFile[]> } = { fields: {}, files: {} }
        if (isMultipartWithBody(c)) {
          try {
            upload = await receiveUpload(c, { tmpDir: join(deps.config.metadataPath, 'tmp') })
          } catch {
            // express-fileupload hands a busboy error (a malformed body) to Express: the production 500 page, nothing logged
            return errorPage(c, 500, 'Internal Server Error')
          }
        }
        const result = await deps.areas.items.upload.handleUpload(c.get('user')!, upload.fields, Object.values(upload.files).flat())
        // Legacy's parser deletes the temp files the handler did not move when the response closes.
        await removeUploadTempFiles(upload.files)
        return uploadResponse(c, result)
      })
  )
}
