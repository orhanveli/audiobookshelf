import { basename } from 'node:path'
import { Hono, type Context } from 'hono'
import type { AppEnv } from '../../app'
import type { AppDeps } from '../../deps'
import { json } from '../../http/json'
import { sendStatus } from '../../http/send-status'
import { canDownload, checkCanAccessLibraryItem } from '../../auth/item-access'
import { canAccessLibrary } from '../../auth/library-access'
import { logger } from '../../lib/logger'
import type { WriteResult, LibraryItemCleanup } from '../../services/libraries/writes'
import { zipResponse } from '../../http/zip'
import { requireLibraryAccess } from '../../http/permissions'
import { qsQuery } from '../../http/query'
import { libraryToOldJSON } from '../../serializers/library'
import { decode } from '../../services/queries/library-filters'

// Legacy's `requireLibraryAccess` writes the coerced `limit`/`page` back into `req.query`: absent or not a number is 0.
const number = (raw: unknown) => (raw === undefined ? 0 : !isNaN(raw as number) ? Number(raw) : 0)
const includeList = (raw: unknown): string[] =>
  String(raw || '')
    .split(',')
    .map((v) => v.trim().toLowerCase())
    .filter((v) => !!v)

/**
 * Ported from legacy `LibraryController` (`findAll`, `findOne`, `getLibraryItems`, filter data, stats, search, personalized, series,
 * authors, narrators, recent episodes) and ApiRouter. Library writes and the sub-resources of later subtasks are still to port (see porting/libraries.md).
 */
/** What the writes answer: the body, or legacy's status with its text (`res.status(n).send(text)`) or bare (`res.sendStatus(n)`). */
const answer = (c: Context<AppEnv>, result: WriteResult) => (result.ok ? json(c, result.value) : result.message === undefined ? sendStatus(c, result.status as 403) : c.body(result.message, result.status as 400, { 'content-type': 'text/html; charset=utf-8' }))

export function libraryRoutes(deps: AppDeps): Hono<AppEnv> {
  // shortcut: A2's `ItemsArea` declares these once it merges; until then the cast stands in and a route that needs them throws (500). Drop the cast then.
  const cleanup = () => deps.areas.items as unknown as LibraryItemCleanup
  const writes = deps.areas.libraries.writes
  return new Hono<AppEnv>()
    // Legacy `router.get(/^\/libraries/, apiCacheManager.middleware)` is a route: it only matters for the `Allow` of an OPTIONS here (the cache itself is a deviation).
    .get('/libraries/*', (_c, next) => next())
    .post('/libraries', async (c) => answer(c, await writes.create(c.get('user')!, c.get('body'))))
    .get('/libraries', async (c) => {
      const user = c.get('user')!
      // An empty `librariesAccessible` without `accessAllLibraries` means no libraries, as in legacy.
      const all = await deps.libraries.getAllWithFolders()
      const libraries: Array<ReturnType<typeof libraryToOldJSON> & { stats?: unknown }> = all.filter((lib) => canAccessLibrary(user, lib.id)).map((lib) => libraryToOldJSON(lib, lib.folders))
      if (String(qsQuery(c).include || '').split(',').includes('stats')) {
        for (const library of libraries) {
          const stats = await deps.areas.libraries.stats.getLibraryListStats(library)
          if (stats) library.stats = stats
        }
      }
      return json(c, { libraries })
    })
    .get('/libraries/:id', requireLibraryAccess, async (c) => {
      const library = c.get('library')!
      if (String(qsQuery(c).include || '').split(',').includes('filterdata')) {
        const stats = deps.areas.libraries.stats
        const filterdata = await stats.getFilterData(library.mediaType!, library.id)
        return json(c, { filterdata, issues: filterdata.numIssues, numUserPlaylists: await stats.getNumPlaylistsForUserAndLibrary(c.get('user')!.id, library.id), library: libraryToOldJSON(library, library.folders) })
      }
      return json(c, libraryToOldJSON(library, library.folders))
    })
    .patch('/libraries/:id', requireLibraryAccess, async (c) => answer(c, await writes.update(c.get('user')!, c.get('library')!, c.get('body'), cleanup())))
    .delete('/libraries/:id', requireLibraryAccess, async (c) => answer(c, await writes.delete(c.get('user')!, c.get('library')!, cleanup())))
    .get('/libraries/:id/filterdata', requireLibraryAccess, async (c) => {
      const library = c.get('library')!
      return json(c, await deps.areas.libraries.stats.getFilterData(library.mediaType!, library.id))
    })
    .get('/libraries/:id/search', requireLibraryAccess, async (c) => {
      const q = qsQuery(c).q
      if (!q || typeof q !== 'string') return c.body('Invalid request. Query param "q" must be a string', 400, { 'content-type': 'text/html; charset=utf-8' })
      // Legacy's middleware already coerced `limit`; a zero (or none) falls back to 12.
      const raw = qsQuery(c).limit
      const limit = number(raw) || 12
      return json(c, await deps.areas.libraries.stats.search(c.get('library')!, c.get('user')!, q.trim(), limit))
    })
    .get('/libraries/:id/stats', requireLibraryAccess, async (c) => json(c, await deps.areas.libraries.stats.getStats(c.get('library')!, c.get('user')!)))
    .get('/libraries/:id/personalized', requireLibraryAccess, async (c) => {
      const query = qsQuery(c)
      // Legacy's middleware wrote the coerced number back; `limit || 10`.
      const limit = number(query.limit) || 10
      return json(c, await deps.areas.libraries.personalized.getPersonalizedShelves(c.get('library')!, c.get('user')!, includeList(query.include), limit))
    })
    .get('/libraries/:id/series', requireLibraryAccess, async (c) => {
      const query = qsQuery(c)
      const include = includeList(query.include)
      const limit = number(query.limit)
      const page = number(query.page)
      const sortBy = query.sort as string | undefined
      const sortDesc = query.desc === '1'
      const filterBy = query.filter as string | undefined
      const { series, count } = await deps.areas.libraries.browse.getSeries(c.get('library')!, c.get('user')!, { filterBy, sortBy, sortDesc, include, limit, offset: page * limit })
      return json(c, { results: series, total: count, limit, page, sortBy, sortDesc, filterBy, minified: query.minified === '1', include: include.join(',') })
    })
    .get('/libraries/:id/series/:seriesId', requireLibraryAccess, async (c) => {
      const found = await deps.areas.libraries.browse.getSeriesById(c.get('library')!, c.get('user')!, c.req.param('seriesId'), includeList(qsQuery(c).include))
      return found ? json(c, found) : sendStatus(c, 404)
    })
    .get('/libraries/:id/authors', requireLibraryAccess, async (c) => {
      const query = qsQuery(c)
      const limit = number(query.limit)
      const page = number(query.page)
      // Legacy: `req.query.limit && !isNaN(limit) && !isNaN(page)`; an absent `page` is NaN.
      const paginated = !!limit && query.page !== undefined
      const sortBy = query.sort as string | undefined
      const sortDesc = query.desc === '1'
      const { authors, count } = await deps.areas.libraries.browse.getAuthors(c.get('library')!, c.get('user')!, { sortBy, sortDesc, paging: paginated ? { limit, page } : null })
      if (!paginated) return json(c, { authors })
      return json(c, { results: authors, total: count, limit, page, sortBy, sortDesc, filterBy: query.filter, minified: query.minified === '1', include: query.include })
    })
    .get('/libraries/:id/narrators', requireLibraryAccess, async (c) => json(c, { narrators: await deps.areas.libraries.browse.getNarrators(c.get('library')!, c.get('user')!) }))
    .get('/libraries/:id/recent-episodes', requireLibraryAccess, async (c) => {
      const library = c.get('library')!
      if (library.mediaType !== 'podcast') return sendStatus(c, 404)
      const query = qsQuery(c)
      const limit = number(query.limit)
      const page = number(query.page)
      return json(c, { episodes: await deps.areas.libraries.browse.getRecentEpisodes(library, c.get('user')!, limit, page * limit), limit, page })
    })
    .get('/libraries/:id/items', requireLibraryAccess, async (c) => {
      const library = c.get('library')!
      const user = c.get('user')!
      const query = qsQuery(c)
      const include = includeList(query.include)
      const limit = number(query.limit)
      const page = number(query.page)
      const filterBy = query.filter as string | undefined
      const opts = { filterBy, sortBy: query.sort as string | undefined, sortDesc: query.desc === '1', limit, offset: page * limit, minified: query.minified === '1', collapseseries: query.collapseseries === '1', include }
      const payload: Record<string, unknown> = {
        results: [],
        total: undefined,
        limit,
        page,
        sortBy: opts.sortBy,
        sortDesc: opts.sortDesc,
        filterBy,
        mediaType: library.mediaType,
        minified: opts.minified,
        collapseseries: opts.collapseseries,
        include: include.join(',')
      }
      // Legacy: collapsing sub-series is its own in-memory path.
      const filterByGroup = filterBy?.split('.').shift()
      const filterByValue = filterByGroup ? decode(filterBy!.replace(`${filterByGroup}.`, '')) : null
      const items = deps.areas.libraries.items
      if (filterByGroup === 'series' && filterByValue !== 'no-series' && opts.collapseseries) {
        const collapsed = await items.handleCollapseSubseries(opts, page, decode(filterBy!.split('.')[1]!) ?? '', user, library)
        payload.results = collapsed.results
        payload.total = collapsed.total
        payload.sortBy = collapsed.sortBy
      } else {
        const { libraryItems, count } = await items.getByFilterAndSort(library, user, opts)
        payload.results = libraryItems
        payload.total = count
      }
      payload.offset = opts.offset
      return json(c, payload)
    })
    .delete('/libraries/:id/issues', requireLibraryAccess, async (c) => {
      const done = await writes.removeLibraryItemsWithIssues(c.get('user')!, c.get('library')!, cleanup())
      return sendStatus(c, done ? 200 : 403)
    })
    .get('/libraries/:id/episode-downloads', requireLibraryAccess, (c) => json(c, deps.ports.podcastDownloads.getDownloadQueueDetails(c.get('library')!.id)))
    .patch('/libraries/:id/narrators/:narratorId', requireLibraryAccess, async (c) => answer(c, await writes.updateNarrator(c.get('user')!, c.get('library')!, c.req.param('narratorId'), c.get('body'))))
    .delete('/libraries/:id/narrators/:narratorId', requireLibraryAccess, async (c) => answer(c, await writes.removeNarrator(c.get('user')!, c.get('library')!, c.req.param('narratorId'))))
    .post('/libraries/:id/scan', requireLibraryAccess, (c) => {
      const user = c.get('user')!
      if (user.type !== 'admin' && user.type !== 'root') {
        logger.error(`[LibraryController] Non-admin user "${user.username}" attempted to scan library`)
        return sendStatus(c, 403)
      }
      // Legacy answers first and keeps scanning: the scan runs after this response, a failure is logged (nothing awaits it).
      const force = qsQuery(c).force === '1'
      void writes.scan(c.get('library')!, force).catch((error) => logger.error('[LibraryController] Scan failed', error))
      return sendStatus(c, 200)
    })
    .post('/libraries/order', async (c) => answer(c, await writes.reorder(c.get('user')!, c.get('body'))))
    .post('/libraries/:id/remove-metadata', requireLibraryAccess, async (c) => answer(c, await writes.removeAllMetadataFiles(c.get('user')!, c.get('library')!, qsQuery(c).ext)))
    .get('/libraries/:id/podcast-titles', requireLibraryAccess, async (c) => answer(c, await writes.getPodcastTitles(c.get('user')!, c.get('library')!)))
    .get('/libraries/:id/download', requireLibraryAccess, async (c) => {
      const user = c.get('user')!
      if (!canDownload(user)) {
        logger.warn(`User "${user.username}" attempted to download without permission`)
        return sendStatus(c, 403)
      }
      const ids = qsQuery(c).ids
      if (!ids || typeof ids !== 'string') return c.body('Invalid request. ids must be a string', 400, { 'content-type': 'text/html; charset=utf-8' })
      const itemIds = ids.split(',')
      const library = c.get('library')!
      const found = await deps.libraryItems.findAllExpandedWhere({ ids: itemIds, libraryId: library.id })
      for (const item of found) if (!checkCanAccessLibraryItem(user, item)) return sendStatus(c, 403)
      if (found.length < itemIds.length) logger.warn(`[LibraryController] User "${user.username}" requested ${itemIds.length} items but only ${found.length} are in library "${library.id}"`)
      logger.info(`[LibraryController] User "${user.username}" requested download for items "${itemIds}"`)
      if (!found.length) {
        logger.warn(`[LibraryController] No library items found for ids "${itemIds}"`)
        return c.body('Library items not found', 404, { 'content-type': 'text/html; charset=utf-8' })
      }
      const filename = `LibraryItems-${Date.now()}.zip`
      return zipResponse(c, filename, found.map((li) => (li.isFile ? { path: li.path!, name: basename(li.path!) } : { dir: li.path!, name: basename(li.path!) })))
    })
}
