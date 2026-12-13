import { Hono, type Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { AppEnv } from '../../app'
import type { AppDeps } from '../../deps'
import { json } from '../../http/json'
import { errorPage } from '../../http/not-found'
import { qsQuery } from '../../http/query'
import { sendStatus } from '../../http/send-status'
import { cronValidate } from '../../lib/cron-validate'
import { logger } from '../../lib/logger'
import type { AuthedUser } from '../../services/tokens'

// Legacy `res.status(n).send('text')`.
const text = (c: Context, body: string, status: ContentfulStatusCode) => c.body(body, status, { 'content-type': 'text/html; charset=utf-8' })
// Where legacy's async handler throws: its unhandledRejection handler exits the process; here the request fails (porting/admin.md, P2-R26).
const crash = (c: Context) => errorPage(c, 500, 'Internal Server Error')
// Legacy `user.isAdminOrUp`.
const isAdminOrUp = (user: AuthedUser) => user.type === 'admin' || user.type === 'root'

/**
 * Legacy `DELETE /tags/:tag` and `/genres/:genre`: Express decodes the param (a malformed escape is its 400 page, `Failed to
 * decode param`; Hono would hand the raw text on), legacy decodes it once more, then base64. The 500 page where that second
 * `decodeURIComponent` throws: legacy's async handler rejects and the process exits (porting/admin.md, P2-R26).
 */
function base64Param(c: Context): string | Response {
  // Non-strict routing (`http/base-path.ts`) lets one trailing slash through, as Express's `strict: false` does; the param is the segment before it.
  const raw = new URL(c.req.url).pathname.replace(/\/$/, '').split('/').pop()!
  let once: string
  try {
    once = decodeURIComponent(raw)
  } catch {
    return errorPage(c, 400, 'Bad Request')
  }
  try {
    return Buffer.from(decodeURIComponent(once), 'base64').toString()
  } catch {
    return crash(c)
  }
}

/** A8 admin: settings, tags/genres, logger, backups, filesystem, notifications, emails, stats, tools, tasks. Pre-mounted in `routes/api/index.ts` (S4); legacy `MiscController` (ApiRouter.js:352-366). */
export function adminRoutes(deps: AppDeps): Hono<AppEnv> {
  const { settings: settingsService, tagsGenres } = deps.areas.admin
  return new Hono<AppEnv>()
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
