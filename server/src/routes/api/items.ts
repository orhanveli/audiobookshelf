import { existsSync } from 'node:fs'
import { extname, join } from 'node:path'
import { Hono, type Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { AppEnv } from '../../app'
import { canDownload, checkCanAccessLibraryItem, isAdminOrUp } from '../../auth/item-access'
import { canAccessLibrary } from '../../auth/library-access'
import type { AppDeps } from '../../deps'
import { json } from '../../http/json'
import { requireAuthor } from '../../http/author'
import { requireLibraryItem } from '../../http/library-item'
import { requireSeries } from '../../http/series'
import { errorPage } from '../../http/not-found'
import { qsQuery } from '../../http/query'
import { pipeFile, sendFile, xAccelResponse, type SendFileError } from '../../http/send-file'
import { sendStatus } from '../../http/send-status'
import { receiveUpload, removeUploadTempFiles, requireUploadPermission } from '../../http/upload'
import { zipResponse } from '../../http/zip'
import type { CacheOptions, CacheResult } from '../../services/cache-manager'
import type { AuthorResult } from '../../services/items/authors'
import type { CoverResponse } from '../../services/items/covers'
import type { SeriesResult } from '../../services/items/series'
import { isUUID } from '../../lib/legacy-utils'
import { logger } from '../../lib/logger'
import { getAudioMimeTypeFromExtname } from '../../lib/mime'
import { bookIncludedAudioFiles } from '../../serializers/book'
import { downloadAudioMimeType, findEbookFile } from '../../services/items/files'
import type { UpdateResult } from '../../services/items/update'
import type { UploadResult } from '../../services/items/upload'
import { isPodcastMedia } from '../../services/library-items'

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

/** `getCover` / `getImage` options: `format || (reqSupportsWebp ? 'webp' : 'jpeg')`, `clampPositiveInt(x ? parseInt(x) : null, 4096)`. */
function imageOptions(c: Context<AppEnv>, query: Record<string, unknown>): CacheOptions {
  const accept = c.req.header('accept')
  const clamp = (value: unknown) => {
    const n = value ? parseInt(String(value)) : null
    return n == null || !Number.isFinite(n) || n <= 0 ? null : Math.min(Math.floor(n), 4096)
  }
  // a repeated `format` is an array, which the format check refuses (400)
  return { format: (query.format || (accept && (accept.includes('image/webp') || accept === '*/*') ? 'webp' : 'jpeg')) as string, height: clamp(query.height), width: clamp(query.width) }
}

/** Express `req.query.hard == 1`: JavaScript's loose equality on the query value. */
const looseEqualsOne = (value: unknown) => value !== undefined && Number(String(value)) === 1

/** Legacy `ScanResult` (`utils/constants.js`) by value: `Object.keys(ScanResult).find((key) => ScanResult[key] == result)`. */
const SCAN_RESULT_NAMES = ['NOTHING', 'ADDED', 'UPDATED', 'REMOVED', 'UPTODATE']

/** A cover, author or series service result: JSON, `sendStatus`, or `res.status(n).send(text)` (text/html). */
function resultResponse(c: Context<AppEnv>, result: CoverResponse | AuthorResult | SeriesResult): Response {
  // Legacy throws inside the async handler and its unhandledRejection handler exits the process (porting/items.md)
  if (result.kind === 'crash') return errorPage(c, 500, 'Internal Server Error')
  if (result.kind === 'json') return json(c, result.body)
  if (result.kind === 'status') return sendStatus(c, result.status)
  return c.body(result.message, result.status, HTML)
}

/** `CacheManager.handleCoverCache` / `handleAuthorCache`: a status, or the file piped (X-Accel for covers only). */
function cacheResponse(c: Context<AppEnv>, result: CacheResult, xAccel: boolean): Response {
  if ('status' in result) return sendStatus(c, result.status)
  return (xAccel ? xAccelResponse(c, result.path) : null) ?? pipeFile(c, result.path, result.contentType)
}

function updateResponse(c: Context<AppEnv>, result: UpdateResult): Response {
  switch (result.kind) {
    case 'json':
      return json(c, result.body)
    case 'status':
      return sendStatus(c, result.status as ContentfulStatusCode)
    case 'html':
      return c.body(result.message, result.status, HTML)
    case 'crash':
      // Legacy throws inside the async handler and its unhandledRejection handler exits the process (porting/items.md)
      return errorPage(c, 500, 'Internal Server Error')
  }
}

/** A2 items: `/items`, `/authors`, `/series`, `/cache`, `/upload` and the item files and covers. Pre-mounted in `routes/api/index.ts` (S4); the area adds its routes here. */
export function itemRoutes(deps: AppDeps): Hono<AppEnv> {
  return (
    new Hono<AppEnv>()
      .post('/items/batch/delete', async (c) => {
        const result = await deps.areas.items.deleter.batchDelete(c.get('user')!, c.get('body')?.libraryItemIds, looseEqualsOne(qsQuery(c).hard))
        if ('crash' in result) return errorPage(c, 500, 'Internal Server Error')
        return result.message ? c.body(result.message, result.status as 400, HTML) : sendStatus(c, result.status as ContentfulStatusCode)
      })
      .post('/items/batch/update', async (c) => updateResponse(c, await deps.areas.items.update.batchUpdate(c.get('user')!, c.get('body'))))
      .post('/items/batch/get', async (c) => {
        const result = await deps.areas.items.read.batchGet(c.get('user')!, c.get('body').libraryItemIds)
        if (!('status' in result)) return json(c, result)
        return result.message ? c.body(result.message, result.status, HTML) : sendStatus(c, result.status)
      })
      .post('/items/batch/scan', async (c) => {
        const user = c.get('user')!
        if (!isAdminOrUp(user)) {
          logger.warn(`Non-admin user "${user.username}" other than admin attempted to batch scan library items`)
          return sendStatus(c, 403)
        }
        const libraryItemIds = c.get('body')?.libraryItemIds as { length?: number } | undefined
        if (!libraryItemIds?.length) return sendStatus(c, 400)
        const items = await deps.areas.items.read.batchScanItems(libraryItemIds)
        if (items === 'crash') return errorPage(c, 500, 'Internal Server Error')
        if (!items.length) return sendStatus(c, 400)
        // The library is checked on its own too: an item whose media row is missing is not in the expanded list.
        const expanded = await deps.libraryItems.findAllExpandedWhere({ ids: items.map((item) => item.id) })
        if (items.some((item) => !canAccessLibrary(user, item.libraryId!)) || expanded.some((item) => !checkCanAccessLibraryItem(user, item))) return sendStatus(c, 403)
        // Legacy answers 200 first, then scans one item after the other and recounts the library's issues.
        void (async () => {
          for (const item of items) {
            if (item.isFile) {
              logger.warn(`[LibraryItemController] Re-scanning file library items not yet supported`)
              continue
            }
            try {
              await deps.ports.scan.scanLibraryItem(item.id)
            } catch (error) {
              logger.error(`[LibraryItemController] Batch scan failed for library item "${item.id}"`, error)
            }
          }
          await deps.filterData.resetLibraryIssuesFilterData(items[0]!.libraryId!)
        })().catch((error) => logger.error(`[LibraryItemController] Batch scan failed`, error))
        return sendStatus(c, 200)
      })
      .get('/items/:id', requireLibraryItem, async (c) => {
        const { expanded, include, episode } = qsQuery(c)
        // Legacy calls `.split` on an array or object `include` and the rejection exits the process (porting/items.md).
        if (include && typeof include !== 'string') return errorPage(c, 500, 'Internal Server Error')
        const query = { expanded, include: typeof include === 'string' ? include : undefined, episode }
        return json(c, await deps.areas.items.read.findOne(c.get('user')!, c.get('libraryItem')!, query))
      })
      .delete('/items/:id', requireLibraryItem, async (c) => {
        await deps.areas.items.deleter.deleteItem(c.get('libraryItem')!, looseEqualsOne(qsQuery(c).hard))
        return sendStatus(c, 200)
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
      .patch('/items/:id/media', requireLibraryItem, async (c) => updateResponse(c, await deps.areas.items.update.updateMedia(c.get('user')!, c.get('libraryItem')!, c.get('body'))))
      // LibraryItemController.getCover: public (authMiddleware), no item lookup
      .get('/items/:id/cover', async (c) => {
        const query = qsQuery(c)
        const cacheControl = query.ts ? 'private, max-age=86400' : undefined
        if (cacheControl) c.header('Cache-Control', cacheControl)
        const libraryItemId = c.req.param('id')
        if (!isUUID(libraryItemId)) return sendStatus(c, 400)
        if (query.raw) {
          const coverPath = await deps.libraryItems.getCoverPath(libraryItemId)
          if (!coverPath || !existsSync(coverPath)) return sendStatus(c, 404)
          // Express `send` keeps a Cache-Control already set; sendFile's own default would replace it
          return xAccelResponse(c, coverPath) ?? sendFile(c, coverPath, cacheControl ? { headers: { 'Cache-Control': cacheControl } } : {})
        }
        return cacheResponse(c, await deps.areas.items.cache.handleCoverCache(libraryItemId, imageOptions(c, query)), true)
      })
      .post('/items/:id/cover', requireLibraryItem, requireUploadPermission, async (c) => {
        let upload: Awaited<ReturnType<typeof receiveUpload>> | null = null
        if (isMultipartWithBody(c)) {
          try {
            upload = await receiveUpload(c, { tmpDir: join(deps.config.metadataPath, 'tmp') })
          } catch {
            return errorPage(c, 500, 'Internal Server Error')
          }
        }
        try {
          const covers = upload?.files.cover ?? []
          const body = upload ? upload.fields : c.get('body')
          // express-fileupload gives an array for a repeated field; without a `url` legacy then reads `.name` of the array and throws (porting/items.md)
          if (covers.length > 1 && !body?.url) return errorPage(c, 500, 'Internal Server Error')
          return resultResponse(c, (await deps.areas.items.covers.uploadCoverRequest(c.get('user')!, c.get('libraryItem')!, body, covers[0], true))!)
        } finally {
          if (upload) await removeUploadTempFiles(upload.files)
        }
      })
      .patch('/items/:id/cover', requireLibraryItem, async (c) => resultResponse(c, await deps.areas.items.covers.updateCover(c.get('libraryItem')!, c.get('body'))))
      .delete('/items/:id/cover', requireLibraryItem, async (c) => resultResponse(c, await deps.areas.items.covers.removeCover(c.get('libraryItem')!)))
      .patch('/items/:id/tracks', requireLibraryItem, async (c) => updateResponse(c, await deps.areas.items.update.updateTracks(c.get('libraryItem')!, c.get('body'))))
      .post('/items/:id/scan', requireLibraryItem, async (c) => {
        const user = c.get('user')!
        const item = c.get('libraryItem')!
        if (!isAdminOrUp(user)) {
          logger.error(`[LibraryItemController] Non-admin user "${user.username}" attempted to scan library item`)
          return sendStatus(c, 403)
        }
        if (item.isFile) {
          logger.error(`[LibraryItemController] Re-scanning file library items not yet supported`)
          return sendStatus(c, 500)
        }
        const result = await deps.ports.scan.scanLibraryItem(item.id)
        await deps.filterData.resetLibraryIssuesFilterData(item.libraryId!)
        return json(c, { result: SCAN_RESULT_NAMES[result] })
      })
      .get('/items/:id/metadata-object', requireLibraryItem, async (c) => {
        const user = c.get('user')!
        const item = c.get('libraryItem')!
        if (!isAdminOrUp(user)) {
          logger.error(`[LibraryItemController] Non-admin user "${user.username}" attempted to get metadata object`)
          return sendStatus(c, 403)
        }
        if (item.isMissing || isPodcastMedia(item.media) || !bookIncludedAudioFiles(item.media).length) {
          logger.error(`[LibraryItemController] getMetadataObject: Invalid library item "${item.media.title}"`)
          return sendStatus(c, 400)
        }
        return json(c, await deps.ports.mediaTools.metadataObject(item))
      })
      .post('/items/:id/chapters', requireLibraryItem, async (c) => updateResponse(c, await deps.areas.items.update.updateChapters(c.get('user')!, c.get('libraryItem')!, c.get('body'))))
      .get('/items/:id/ffprobe/:fileid', requireLibraryItem, async (c) => {
        const user = c.get('user')!
        const item = c.get('libraryItem')!
        if (!isAdminOrUp(user)) {
          logger.error(`[LibraryItemController] Non-admin user "${user.username}" attempted to get ffprobe data`)
          return sendStatus(c, 403)
        }
        const fileId = c.req.param('fileid')
        // `LibraryItem.getAudioFileWithIno`
        const audioFile = isPodcastMedia(item.media) ? item.media.podcastEpisodes.find((pe) => pe.audioFile?.ino === fileId)?.audioFile : (item.media.audioFiles ?? []).find((af) => af.ino === fileId)
        if (!audioFile) {
          logger.error(`[LibraryItemController] Audio file not found with inode value ${fileId}`)
          return sendStatus(c, 404)
        }
        return json(c, await deps.ports.mediaTools.ffprobe(audioFile.metadata.path))
      })
      // LibraryItemController.getLibraryFile: res.sendFile without a callback, so errors are the finalhandler pages.
      .get('/items/:id/file/:fileid', requireLibraryItem, async (c) => {
        const path = c.get('libraryFile')!.metadata.path
        return xAccelResponse(c, path) ?? sendFile(c, path, { contentType: getAudioMimeTypeFromExtname(extname(path)) ?? undefined })
      })
      .delete('/items/:id/file/:fileid', requireLibraryItem, async (c) => {
        await deps.areas.items.deleter.deleteLibraryFile(c.get('user')!, c.get('libraryItem')!, c.get('libraryFile')!)
        return sendStatus(c, 200)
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
      .patch('/items/:id/ebook/:fileid/status', requireLibraryItem, async (c) => updateResponse(c, await deps.areas.items.update.updateEbookFileStatus(c.get('libraryItem')!, c.get('libraryFile')!)))
      // MiscController.handleUpload, behind requireUploadPermission so a user without `upload` writes nothing to disk.
      .post('/upload', requireUploadPermission, async (c) => {
        let upload: Awaited<ReturnType<typeof receiveUpload>> = { fields: {}, files: {} }
        if (isMultipartWithBody(c)) {
          try {
            upload = await receiveUpload(c, { tmpDir: join(deps.config.metadataPath, 'tmp') })
          } catch {
            // express-fileupload hands a busboy error (a malformed body) to Express: the production 500 page, nothing logged
            return errorPage(c, 500, 'Internal Server Error')
          }
        }
        try {
          return uploadResponse(c, await deps.areas.items.upload.handleUpload(c.get('user')!, upload.fields, Object.values(upload.files).flat()))
        } finally {
          // Legacy's parser deletes the temp files the handler did not move when the response closes, a thrown handler included.
          await removeUploadTempFiles(upload.files)
        }
      })
      // AuthorController (ApiRouter.js:218-224 order; `POST /authors/:id/match` is A7's)
      .get('/authors/:id', requireAuthor, async (c) => {
        const include = qsQuery(c).include || ''
        // Legacy calls `.split` on an array or object `include` and the rejection exits the process (porting/items.md).
        if (typeof include !== 'string') return errorPage(c, 500, 'Internal Server Error')
        return json(c, await deps.areas.items.authors.findOne(c.get('user')!, c.get('author')!, include.split(',')))
      })
      .patch('/authors/:id', requireAuthor, async (c) => resultResponse(c, await deps.areas.items.authors.update(c.get('author')!, c.get('body'))))
      .delete('/authors/:id', requireAuthor, async (c) => {
        await deps.areas.items.authors.delete(c.get('author')!)
        return sendStatus(c, 200)
      })
      // AuthorController.getImage: public (authMiddleware), no author lookup before the options
      .get('/authors/:id/image', async (c) => {
        const query = qsQuery(c)
        const authorId = c.req.param('id')
        if (!isUUID(authorId)) return sendStatus(c, 400)
        if (query.raw) {
          const author = await deps.areas.items.authors.getById(authorId)
          if (!author) {
            logger.warn(`[AuthorController] Author "${authorId}" not found`)
            return sendStatus(c, 404)
          }
          if (!author.imagePath || !existsSync(author.imagePath)) {
            logger.warn(`[AuthorController] Author "${author.name}" has invalid imagePath: ${author.imagePath}`)
            return sendStatus(c, 404)
          }
          return sendFile(c, author.imagePath)
        }
        return cacheResponse(c, await deps.areas.items.cache.handleAuthorCache(authorId, imageOptions(c, query)), false)
      })
      .post('/authors/:id/image', requireAuthor, async (c) => resultResponse(c, await deps.areas.items.authors.uploadImage(c.get('user')!, c.get('author')!, c.get('body'))))
      .delete('/authors/:id/image', requireAuthor, async (c) => resultResponse(c, await deps.areas.items.authors.deleteImage(c.get('author')!)))
      // SeriesController
      .get('/series/:id', requireSeries, async (c) => {
        const include = qsQuery(c).include || ''
        // Legacy calls `.split` on an array or object `include` and the rejection exits the process (porting/items.md).
        if (typeof include !== 'string') return errorPage(c, 500, 'Internal Server Error')
        const includes = include
          .split(',')
          .map((v) => v.trim())
          .filter((v) => !!v)
        return json(c, await deps.areas.items.series.findOne(c.get('user')!, c.get('series')!, c.get('libraryItemsInSeries')!, includes))
      })
      .patch('/series/:id', requireSeries, async (c) => resultResponse(c, await deps.areas.items.series.update(c.get('series')!, c.get('body'))))
      // CacheController: admin and up
      .post('/cache/purge', async (c) => {
        if (!isAdminOrUp(c.get('user')!)) return sendStatus(c, 403)
        await deps.areas.items.cache.purgeAll()
        return sendStatus(c, 200)
      })
      .post('/cache/items/purge', async (c) => {
        if (!isAdminOrUp(c.get('user')!)) return sendStatus(c, 403)
        await deps.areas.items.cache.purgeItems()
        return sendStatus(c, 200)
      })
  )
}
