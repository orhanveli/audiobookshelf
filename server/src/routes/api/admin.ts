import { Hono, type Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { AppEnv } from '../../app'
import type { AppDeps } from '../../deps'
import { json } from '../../http/json'
import { errorPage } from '../../http/not-found'
import { qsQuery } from '../../http/query'
import { disableIdleTimeout, sendFile, xAccelResponse } from '../../http/send-file'
import { sendStatus } from '../../http/send-status'
import { receiveUpload, removeUploadTempFiles } from '../../http/upload'
import type { PortResult } from '../../ports'
import { notificationData } from '../../services/admin/notifications'
import { canEmbed } from '../../services/admin/tools'
import { isPodcastMedia, type LibraryItemExpanded } from '../../services/library-items'
import { bookHasAudioTracks } from '../../serializers/book'
import { canAccessLibrary } from '../../auth/library-access'
import { canUpload, checkCanAccessLibraryItem, isAdminOrUp } from '../../auth/item-access'
import { cronValidate } from '../../lib/cron-validate'
import { logger } from '../../lib/logger'
import { UploadError } from '../../lib/upload-path'
import { join } from 'node:path'
import { canUseDevice } from '../../serializers/user'

// Legacy `res.status(n).send('text')`.
const text = (c: Context, body: string, status: ContentfulStatusCode) => c.body(body, status, { 'content-type': 'text/html; charset=utf-8' })
// Where legacy's async handler throws: its unhandledRejection handler exits the process; here the request fails (porting/admin.md, P2-R26).
const crash = (c: Context) => errorPage(c, 500, 'Internal Server Error')
// A legacy answer with a status: its text, or `sendStatus` when there is none (a port's failure, a service's `Answer` / `BatchItems`).
const answer = (c: Context, result: { status: number; message?: string }) => (result.message === undefined ? sendStatus(c, result.status as ContentfulStatusCode) : text(c, result.message, result.status as ContentfulStatusCode))
// A legacy manager's own answer (`EmailManager`, `BackupManager.requestApplyBackup`): 200 (`sendStatus`) on success.
const portResult = (c: Context, result: PortResult) => (result.ok ? sendStatus(c, 200) : answer(c, result))

/**
 * A route param as Express gives it: the raw path segment `fromEnd` places before the last one (after one trailing slash,
 * which non-strict routing lets through like Express's `strict: false`), decoded once. A malformed escape is Express's 400
 * page (`Failed to decode param`); Hono would hand the raw text on.
 */
function pathParam(c: Context, fromEnd = 0): string | Response {
  const segments = new URL(c.req.url).pathname.replace(/\/$/, '').split('/')
  try {
    return decodeURIComponent(segments[segments.length - 1 - fromEnd]!)
  } catch {
    return errorPage(c, 400, 'Bad Request')
  }
}

/**
 * Legacy `DELETE /tags/:tag` and `/genres/:genre`: legacy decodes the Express param once more, then base64. The 500 page where
 * that second `decodeURIComponent` throws: legacy's async handler rejects and the process exits (porting/admin.md, P2-R26).
 */
function base64Param(c: Context): string | Response {
  const once = pathParam(c)
  if (once instanceof Response) return once
  try {
    return Buffer.from(decodeURIComponent(once), 'base64').toString()
  } catch {
    return crash(c)
  }
}

/** A8 admin: settings, tags/genres, logger, backups, filesystem, notifications, emails, stats, tools, tasks. Pre-mounted in `routes/api/index.ts` (S4); legacy `MiscController` (ApiRouter.js:352-366). */
export function adminRoutes(deps: AppDeps): Hono<AppEnv> {
  const { settings: settingsService, tagsGenres, notifications, emails, stats, filesystem, backups, tools } = deps.areas.admin
  // Legacy `NotificationController.middleware`: admin or up (403), then the `:id` notification (404). Express decodes the param first.
  const notificationOf = async (c: Context, fromEnd: number) => {
    const id = pathParam(c, fromEnd)
    if (id instanceof Response) return id
    if (!isAdminOrUp(c.get('user')!)) return sendStatus(c, 403)
    return (await notifications.get()).notifications.find((n) => n.id === id) ?? sendStatus(c, 404)
  }
  // Legacy `EmailController.adminMiddleware` answers 404 to non-admins; `StatsController.middleware` logs and answers 403.
  const emailAdmin = (c: Context) => (isAdminOrUp(c.get('user')!) ? null : sendStatus(c, 404))
  const statsAdmin = (c: Context) => {
    const user = c.get('user')!
    if (isAdminOrUp(user)) return null
    logger.error(`[StatsController] Non-admin user "${user.username}" attempted to access stats route`)
    return sendStatus(c, 403)
  }
  // Legacy `BackupController.middleware`: admin or up (log, 403), then the `:id` backup (404).
  const backupAdmin = (c: Context) => {
    const user = c.get('user')!
    if (isAdminOrUp(user)) return null
    logger.error(`[BackupController] Non-admin user "${user.username}" attempting to access backups`)
    return sendStatus(c, 403)
  }
  const backupOf = (c: Context, fromEnd: number) => {
    const id = pathParam(c, fromEnd)
    if (id instanceof Response) return id
    return backupAdmin(c) ?? backups.find(id) ?? sendStatus(c, 404)
  }
  // Legacy `ToolsController.middleware`: admin or up (log, 403), then the `:id` item (404) and the user's access to it (403).
  const toolsAdmin = (c: Context) => {
    const user = c.get('user')!
    if (isAdminOrUp(user)) return null
    logger.error(`[LibraryItemController] Non-root user "${user.username}" attempted to access tools route`)
    return sendStatus(c, 403)
  }
  const toolsItem = async (c: Context): Promise<{ id: string; item: LibraryItemExpanded } | Response> => {
    const id = pathParam(c, 1)
    if (id instanceof Response) return id
    const denied = toolsAdmin(c)
    if (denied) return denied
    const item = await deps.libraryItems.getExpandedById(id)
    if (!item?.media) return sendStatus(c, 404)
    if (!checkCanAccessLibraryItem(c.get('user')!, item)) return sendStatus(c, 403)
    return { id, item }
  }
  // Legacy `{ forceEmbedChapters: req.query.forceEmbedChapters === '1', backup: req.query.backup === '1' }`.
  const embedOptions = (c: Context) => {
    const query = qsQuery(c)
    return { forceEmbedChapters: query.forceEmbedChapters === '1', backup: query.backup === '1' }
  }
  return new Hono<AppEnv>()
    .get('/backups', (c) => {
      const denied = backupAdmin(c)
      if (denied) return denied
      const port = deps.ports.backups
      return json(c, { backups: port.list(), backupLocation: port.backupPath(), backupPathEnvSet: port.backupPathEnvSet() })
    })
    .post('/backups', async (c) => {
      const denied = backupAdmin(c)
      if (denied) return denied
      // The answer comes when the backup is done, minutes later for a large library.
      disableIdleTimeout(c)
      const result = await deps.ports.backups.create()
      return result.ok ? json(c, { backups: result.value }) : answer(c, result)
    })
    .post('/backups/upload', async (c) => {
      const denied = backupAdmin(c)
      if (denied) return denied
      // Legacy has no `requireUploadPermission` here; the route is admin only. Without a multipart body or any file legacy's
      // `req.files` is undefined or null and `req.files.file` throws: Express's 500 page.
      if (!/^multipart\//i.test(c.req.header('content-type') ?? '')) return crash(c)
      const { files } = await receiveUpload(c, { tmpDir: join(deps.config.metadataPath, 'tmp') })
      if (!Object.keys(files).length) return crash(c)
      try {
        if (!files.file) {
          logger.error('[BackupController] Upload backup invalid')
          return sendStatus(c, 500)
        }
        // Two `file` parts: legacy's `uploadBackup` reads `.name` of an array and its async throw exits the process (porting/admin.md, P2-R26).
        if (files.file.length > 1) return crash(c)
        // BackupService.upload sanitises the name (BackupManager.js:110).
        const result = await deps.ports.backups.upload(files.file[0]!)
        return result.ok ? json(c, { backups: result.value }) : answer(c, result)
      } finally {
        await removeUploadTempFiles(files)
      }
    })
    .patch('/backups/path', async (c) => {
      const denied = backupAdmin(c)
      if (denied) return denied
      return answer(c, await backups.updatePath(c.get('body').path))
    })
    .delete('/backups/:id', async (c) => {
      const backup = backupOf(c, 0)
      if (backup instanceof Response) return backup
      await deps.ports.backups.remove(backup.id)
      return json(c, { backups: deps.ports.backups.list() })
    })
    .get('/backups/:id/download', (c) => {
      const backup = backupOf(c, 1)
      if (backup instanceof Response) return backup
      const path = deps.ports.backups.filePath(backup.id) ?? backup.fullPath
      const accel = xAccelResponse(c, path)
      if (accel) return accel
      c.header('Content-disposition', 'attachment; filename=' + backup.filename)
      return sendFile(c, path)
    })
    .get('/backups/:id/apply', async (c) => {
      const backup = backupOf(c, 1)
      if (backup instanceof Response) return backup
      // As for create: unpacking a large backup takes minutes.
      disableIdleTimeout(c)
      return portResult(c, await deps.ports.backups.apply(backup.id, c.get('user')!.id))
    })
    .post('/tools/item/:id/encode-m4b', async (c) => {
      const found = await toolsItem(c)
      if (found instanceof Response) return found
      const { id, item } = found
      if (item.isMissing || item.isInvalid) {
        logger.error(`[MiscController] encodeM4b: library item not found or invalid ${id}`)
        return text(c, 'Audiobook not found', 404)
      }
      if (isPodcastMedia(item.media)) {
        logger.error(`[MiscController] encodeM4b: Invalid library item ${id}: not a book`)
        return text(c, 'Invalid library item: not a book', 400)
      }
      if (!bookHasAudioTracks(item.media)) {
        logger.error(`[MiscController] encodeM4b: Invalid audiobook ${id}: no audio tracks`)
        return text(c, 'Invalid audiobook: no audio tracks', 400)
      }
      if (deps.ports.mediaTools.isEncoding(item.id)) {
        logger.error(`[MiscController] encodeM4b: Audiobook ${id} is already processing`)
        return text(c, 'Audiobook is already processing', 400)
      }
      const options = qsQuery(c)
      logger.info(`[ToolsController] encodeM4b: Starting audiobook merge for "${item.media.title}" with options: ${JSON.stringify(options)}`)
      // CARRY Plan 3: the qs-parsed query is passed as legacy passes it; MediaToolsPort.encodeM4b must validate what reaches ffmpeg.
      deps.ports.mediaTools.encodeM4b(c.get('user')!, item, options)
      return sendStatus(c, 200)
    })
    .delete('/tools/item/:id/encode-m4b', async (c) => {
      const found = await toolsItem(c)
      if (found instanceof Response) return found
      if (!deps.ports.mediaTools.isEncoding(found.id)) return sendStatus(c, 404)
      // Not awaited, as in legacy.
      void deps.ports.mediaTools.cancelEncode(found.id).catch((error) => logger.error('[ToolsController] cancelM4bEncode failed', error))
      return sendStatus(c, 200)
    })
    .post('/tools/item/:id/embed-metadata', async (c) => {
      const found = await toolsItem(c)
      if (found instanceof Response) return found
      const { item } = found
      if (!canEmbed(item)) {
        logger.error(`[ToolsController] Invalid library item`)
        return sendStatus(c, 400)
      }
      if (deps.ports.mediaTools.isEmbedding(item.id)) {
        logger.error(`[ToolsController] Library item (${item.id}) is already in queue or processing`)
        return text(c, 'Library item is already in queue or processing', 400)
      }
      deps.ports.mediaTools.embedMetadata(c.get('user')!, [item], embedOptions(c))
      return sendStatus(c, 200)
    })
    .post('/tools/batch/embed-metadata', async (c) => {
      const denied = toolsAdmin(c)
      if (denied) return denied
      const user = c.get('user')!
      const result = await tools.batchItems(user, (c.get('body') as Record<string, unknown>).libraryItemIds)
      if (!result) return crash(c)
      if (!('items' in result)) return answer(c, result)
      deps.ports.mediaTools.embedMetadata(user, result.items, embedOptions(c))
      return sendStatus(c, 200)
    })
    .get('/tasks', (c) => {
      const include = qsQuery(c).include || ''
      // Legacy's `.split` throws on an array or object (`include[]=`): a synchronous throw, which Express answers with its 500 page.
      if (typeof include !== 'string') return errorPage(c, 500, 'Internal Server Error')
      const data: Record<string, unknown> = { tasks: deps.ports.tasks.tasksJSON() }
      if (include.split(',').includes('queue')) data.queuedTaskData = { embedMetadata: deps.ports.tasks.queuedEmbedMetadata() }
      return json(c, data)
    })
    .patch('/settings', async (c) => {
      const user = c.get('user')!
      if (!isAdminOrUp(user)) {
        logger.error(`User "${user.username}" other than admin attempting to update server settings`)
        return sendStatus(c, 403)
      }
      // express.json is strict, so the body is always an object (or array) here: legacy's `isObject` 400 cannot fire.
      const body = c.get('body')
      if (body.allowIframe == false && deps.config.allowIframe) {
        logger.warn('Cannot disable iframe when ALLOW_IFRAME is enabled in environment')
        return text(c, 'Cannot disable iframe when ALLOW_IFRAME is enabled in environment', 400)
      }
      const filtered = settingsService.patchableOf(body)
      if (filtered.allowedOrigins && !Array.isArray(filtered.allowedOrigins)) return text(c, 'allowedOrigins must be an array', 400)
      await settingsService.updateServerSettings(filtered)
      return json(c, { serverSettings: deps.settings.toJSONForBrowser() })
    })
    .patch('/sorting-prefixes', async (c) => {
      const user = c.get('user')!
      if (!isAdminOrUp(user)) {
        logger.error(`User "${user.username}" other than admin attempting to update server sorting prefixes`)
        return sendStatus(c, 403)
      }
      const raw = c.get('body').sortingPrefixes
      if (!(raw as unknown[] | undefined)?.length || !Array.isArray(raw)) return text(c, 'Invalid request body', 400)
      const trimmed: string[] = []
      for (const p of raw) {
        if (p?.trim === undefined || p?.trim === null) continue
        // An object entry with a `trim` key: legacy's `p?.trim?.()` throws on the value (porting/admin.md, P2-R26).
        if (typeof p !== 'string') return crash(c)
        trimmed.push(p.trim().toLowerCase())
      }
      const sortingPrefixes = [...new Set(trimmed.filter((p) => p))]
      if (!sortingPrefixes.length) return text(c, 'Invalid sortingPrefixes in request body', 400)
      const rowsUpdated = await settingsService.updateSortingPrefixes(sortingPrefixes)
      return json(c, { rowsUpdated, serverSettings: deps.settings.toJSONForBrowser() })
    })
    .get('/tags', async (c) => {
      const user = c.get('user')!
      if (!isAdminOrUp(user)) {
        logger.error(`[MiscController] Non-admin user "${user.username}" attempted to getAllTags`)
        return sendStatus(c, 403)
      }
      const tags = await tagsGenres.getAllTags()
      return tags ? json(c, { tags }) : crash(c)
    })
    .post('/tags/rename', async (c) => {
      const user = c.get('user')!
      if (!isAdminOrUp(user)) {
        logger.error(`[MiscController] Non-admin user "${user.username}" attempted to renameTag`)
        return sendStatus(c, 403)
      }
      const { tag, newTag } = c.get('body')
      if (!tag || !newTag) {
        logger.error('[MiscController] Invalid request body for renameTag')
        return sendStatus(c, 400)
      }
      const result = await tagsGenres.renameTag(tag, newTag)
      return result ? json(c, result) : crash(c)
    })
    .delete('/tags/:tag', async (c) => {
      const user = c.get('user')!
      if (!isAdminOrUp(user)) {
        logger.error(`[MiscController] Non-admin user "${user.username}" attempted to deleteTag`)
        return sendStatus(c, 403)
      }
      const tag = base64Param(c)
      if (tag instanceof Response) return tag
      return json(c, { numItemsUpdated: await tagsGenres.deleteTag(tag) })
    })
    .get('/genres', async (c) => {
      const user = c.get('user')!
      if (!isAdminOrUp(user)) {
        logger.error(`[MiscController] Non-admin user "${user.username}" attempted to getAllGenres`)
        return sendStatus(c, 403)
      }
      return json(c, { genres: await tagsGenres.getAllGenres() })
    })
    .post('/genres/rename', async (c) => {
      const user = c.get('user')!
      if (!isAdminOrUp(user)) {
        logger.error(`[MiscController] Non-admin user "${user.username}" attempted to renameGenre`)
        return sendStatus(c, 403)
      }
      const { genre, newGenre } = c.get('body')
      if (!genre || !newGenre) {
        logger.error('[MiscController] Invalid request body for renameGenre')
        return sendStatus(c, 400)
      }
      const result = await tagsGenres.renameGenre(genre, newGenre)
      return result ? json(c, result) : crash(c)
    })
    .delete('/genres/:genre', async (c) => {
      const user = c.get('user')!
      if (!isAdminOrUp(user)) {
        logger.error(`[MiscController] Non-admin user "${user.username}" attempted to deleteGenre`)
        return sendStatus(c, 403)
      }
      const genre = base64Param(c)
      if (genre instanceof Response) return genre
      return json(c, { numItemsUpdated: await tagsGenres.deleteGenre(genre) })
    })
    .get('/logger-data', (c) => {
      const user = c.get('user')!
      if (!isAdminOrUp(user)) {
        logger.error(`[MiscController] Non-admin user "${user.username}" attempted to get logger data`)
        return sendStatus(c, 403)
      }
      return json(c, { currentDailyLogs: deps.areas.admin.dailyLogs.getMostRecentCurrentDailyLogs() })
    })
    .get('/notifications', async (c) => {
      if (!isAdminOrUp(c.get('user')!)) return sendStatus(c, 403)
      return json(c, { data: notificationData, settings: await notifications.get() })
    })
    .patch('/notifications', async (c) => {
      if (!isAdminOrUp(c.get('user')!)) return sendStatus(c, 403)
      await notifications.update(c.get('body'))
      return sendStatus(c, 200)
    })
    .get('/notificationdata', (c) => (isAdminOrUp(c.get('user')!) ? json(c, notificationData) : sendStatus(c, 403)))
    .get('/notifications/test', async (c) => {
      if (!isAdminOrUp(c.get('user')!)) return sendStatus(c, 403)
      await deps.ports.notifications.fireTestEvent(qsQuery(c).fail === '1')
      return sendStatus(c, 200)
    })
    .post('/notifications', async (c) => {
      if (!isAdminOrUp(c.get('user')!)) return sendStatus(c, 403)
      const settings = await notifications.create(c.get('body'))
      return settings ? json(c, settings) : crash(c)
    })
    .delete('/notifications/:id', async (c) => {
      const notification = await notificationOf(c, 0)
      if (notification instanceof Response) return notification
      return json(c, await notifications.remove(notification.id))
    })
    .patch('/notifications/:id', async (c) => {
      const notification = await notificationOf(c, 0)
      if (notification instanceof Response) return notification
      const settings = await notifications.updateNotification(c.get('body'))
      return settings ? json(c, settings) : crash(c)
    })
    .get('/notifications/:id/test', async (c) => {
      const notification = await notificationOf(c, 1)
      if (notification instanceof Response) return notification
      if (!(await notifications.get()).appriseApiUrl) return text(c, 'Apprise is not configured', 400)
      return sendStatus(c, (await deps.ports.notifications.sendTestNotification(notification)) ? 200 : 500)
    })
    .get('/emails/settings', async (c) => emailAdmin(c) ?? json(c, { settings: await emails.get() }))
    .patch('/emails/settings', async (c) => {
      const denied = emailAdmin(c)
      if (denied) return denied
      const result = await emails.update(c.get('body'))
      return result ? json(c, { settings: result.settings }) : crash(c)
    })
    .post('/emails/test', async (c) => {
      const denied = emailAdmin(c)
      if (denied) return denied
      return portResult(c, await deps.ports.email.sendTest())
    })
    .post('/emails/ereader-devices', async (c) => {
      const denied = emailAdmin(c)
      if (denied) return denied
      const { ereaderDevices } = c.get('body')
      if (!ereaderDevices || !Array.isArray(ereaderDevices)) return text(c, 'Invalid payload. ereaderDevices array required', 400)
      for (const device of ereaderDevices) {
        // Legacy reads `device.name` of a null entry and its process exits (porting/admin.md, P2-R26).
        if (device === null) return crash(c)
        if (!device.name || !device.email) return text(c, 'Invalid payload. ereaderDevices array items must have name and email', 400)
      }
      const result = await emails.update({ ereaderDevices })
      if (!result) return crash(c)
      if (result.updated) deps.ports.realtime.adminEmitter('ereader-devices-updated', { ereaderDevices: result.settings.ereaderDevices })
      return json(c, { ereaderDevices: result.settings.ereaderDevices })
    })
    .post('/emails/send-ebook-to-device', async (c) => {
      const user = c.get('user')!
      const { libraryItemId, deviceName } = c.get('body')
      logger.debug(`[EmailController] Send ebook to device requested by user "${user.username}" for libraryItemId=${libraryItemId}, deviceName=${deviceName}`)
      const device = (await emails.get()).ereaderDevices.find((d) => d.name === deviceName)
      if (!device) return text(c, 'Ereader device not found', 404)
      if (!canUseDevice(device, user)) return sendStatus(c, 403)
      // Legacy looks a non-string id up through Sequelize's value formatting (porting/admin.md); here it finds nothing.
      const libraryItem = typeof libraryItemId === 'string' ? await deps.libraryItems.getExpandedById(libraryItemId) : null
      if (!libraryItem) return text(c, 'Library item not found', 404)
      if (!checkCanAccessLibraryItem(user, libraryItem)) return sendStatus(c, 403)
      const ebookFile = libraryItem.mediaType === 'book' ? (libraryItem.media as { ebookFile?: { metadata: { path: string } } | null }).ebookFile : null
      if (!ebookFile) return text(c, 'Ebook file not found', 404)
      return portResult(c, await deps.ports.email.sendEBookToDevice(ebookFile.metadata.path, device))
    })
    .get('/stats/year/:year', async (c) => {
      // Express decodes the param while routing, before the middleware.
      const param = pathParam(c)
      if (param instanceof Response) return param
      const denied = statsAdmin(c)
      if (denied) return denied
      const year = Number(param)
      if (Number.isNaN(year) || year < 2000 || year > 9999) {
        logger.error(`[StatsController] Invalid year "${year}"`)
        return text(c, 'Invalid year', 400)
      }
      const result = await stats.getStatsForYear(year)
      return result ? json(c, result) : crash(c)
    })
    .get('/stats/server', (c) => {
      const denied = statsAdmin(c)
      if (denied) return denied
      logger.debug('[StatsController] getServerStats')
      return json(c, stats.getServerStats())
    })
    .get('/filesystem', async (c) => {
      const user = c.get('user')!
      if (!isAdminOrUp(user)) {
        logger.error(`[FileSystemController] Non-admin user "${user.username}" attempting to get filesystem paths`)
        return sendStatus(c, 403)
      }
      const query = qsQuery(c)
      const relpath = query.path
      // Legacy `Path.isAbsolute` throws on an array or object `path` and its process exits (porting/admin.md, P2-R26).
      if (relpath && typeof relpath !== 'string') return crash(c)
      const level = Number.isNaN(Number(query.level)) || query.level === null ? 0 : Number(query.level)
      if (relpath && !(await filesystem.isValidPath(relpath as string))) {
        logger.error(`[FileSystemController] Invalid path in query string "${relpath}"`)
        return text(c, 'Invalid "path" query string', 400)
      }
      logger.debug(`[FileSystemController] Getting file paths at ${relpath || 'root'} (${level})`)
      return json(c, { posix: true, directories: await filesystem.getDirectories((relpath as string) || '/', level) })
    })
    .post('/filesystem/pathexists', async (c) => {
      const user = c.get('user')!
      if (!canUpload(user)) {
        logger.error(`[FileSystemController] User "${user.username}" without upload permissions attempting to check path exists`)
        return sendStatus(c, 403)
      }
      const body = c.get('body')
      const { directory, folderPath } = body as Record<string, any>
      if (!directory?.length || typeof directory !== 'string' || !folderPath?.length || typeof folderPath !== 'string') {
        logger.error(`[FileSystemController] Invalid request body: ${JSON.stringify(body)}`)
        return json(c, { error: 'Invalid request body' }, 400)
      }
      try {
        const libraryFolder = await filesystem.findLibraryFolder(folderPath)
        if (!libraryFolder) {
          logger.error(`[FileSystemController] Library folder not found: ${folderPath}`)
          return sendStatus(c, 404)
        }
        if (!canAccessLibrary(user, libraryFolder.libraryId)) {
          logger.error(`[FileSystemController] User "${user.username}" attempting to check path exists for library "${libraryFolder.libraryId}" without access`)
          return sendStatus(c, 403)
        }
        const existing = await filesystem.checkUploadDirectory(libraryFolder.path, directory)
        return json(c, 'libraryItemTitle' in existing ? { exists: true, libraryItemTitle: existing.libraryItemTitle } : { exists: existing.exists })
      } catch (error) {
        if (error instanceof UploadError) {
          logger.error(`[FileSystemController] Filepath is not inside library folder: ${directory}`)
          return sendStatus(c, error.statusCode as ContentfulStatusCode)
        }
        logger.error('[FileSystemController] Failed to check if path exists', directory, error)
        return sendStatus(c, 500)
      }
    })
    .post('/validate-cron', (c) => {
      const expression = c.get('body').expression
      if (!expression) return sendStatus(c, 400)
      if (!cronValidate(expression as string)) {
        logger.warn(`[MiscController] Invalid cron expression ${expression}`)
        return text(c, 'Invalid cron expression', 400)
      }
      return sendStatus(c, 200)
    })
    .post('/watcher/update', (c) => {
      const user = c.get('user')!
      if (!isAdminOrUp(user)) {
        logger.error(`[MiscController] Non-admin user "${user.username}" attempted to updateWatchedPath`)
        return sendStatus(c, 403)
      }
      const { libraryId, path, type, oldPath } = c.get('body') as Record<string, string>
      if (!libraryId || !path || !type) {
        logger.error(`[MiscController] Invalid request body for updateWatchedPath. libraryId: "${libraryId}", path: "${path}", type: "${type}"`)
        return sendStatus(c, 400)
      }
      switch (type) {
        case 'add':
          deps.ports.watcher.onFileAdded(libraryId, path)
          break
        case 'unlink':
          deps.ports.watcher.onFileRemoved(libraryId, path)
          break
        case 'rename':
          if (!oldPath) {
            logger.error('[MiscController] Invalid request body for updateWatchedPath. oldPath is required for rename.')
            return sendStatus(c, 400)
          }
          deps.ports.watcher.onFileRename(libraryId, oldPath, path)
          break
        default:
          logger.error(`[MiscController] Invalid type for updateWatchedPath. type: "${type}"`)
          return sendStatus(c, 400)
      }
      return sendStatus(c, 200)
    })
}
