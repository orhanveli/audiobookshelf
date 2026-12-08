import { Hono } from 'hono'
import type { AppEnv } from '../../app'
import type { AppDeps } from '../../deps'
import { json } from '../../http/json'
import { canAccessLibrary } from '../../auth/library-access'
import { requireLibraryAccess } from '../../http/permissions'
import { qsQuery } from '../../http/query'
import { libraryToOldJSON } from '../../serializers/library'
import { decode } from '../../services/queries/library-filters'

/**
 * Ported from legacy `LibraryController` (`findAll`, `findOne`, `getLibraryItems`) and ApiRouter. Writes, `include=stats` and
 * `include=filterdata` and the other `/libraries/:id/*` sub-resources are Plan 2 (see porting/libraries.md).
 */
export function libraryRoutes(deps: AppDeps): Hono<AppEnv> {
  return new Hono<AppEnv>()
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
    .get('/libraries/:id/filterdata', requireLibraryAccess, async (c) => {
      const library = c.get('library')!
      return json(c, await deps.areas.libraries.stats.getFilterData(library.mediaType!, library.id))
    })
    .get('/libraries/:id/search', requireLibraryAccess, async (c) => {
      const q = qsQuery(c).q
      if (!q || typeof q !== 'string') return c.body('Invalid request. Query param "q" must be a string', 400, { 'content-type': 'text/html; charset=utf-8' })
      // Legacy's middleware already coerced `limit`; a zero (or none) falls back to 12.
      const raw = qsQuery(c).limit
      const limit = (raw === undefined ? 0 : !isNaN(raw as number) ? Number(raw) : 0) || 12
      return json(c, await deps.areas.libraries.stats.search(c.get('library')!, c.get('user')!, q.trim(), limit))
    })
    .get('/libraries/:id/stats', requireLibraryAccess, async (c) => json(c, await deps.areas.libraries.stats.getStats(c.get('library')!, c.get('user')!)))
    .get('/libraries/:id/items', requireLibraryAccess, async (c) => {
      const library = c.get('library')!
      const user = c.get('user')!
      const query = qsQuery(c)
      const include = String(query.include || '')
        .split(',')
        .map((v) => v.trim().toLowerCase())
        .filter((v) => !!v)
      // Legacy's `requireLibraryAccess` writes the coerced number back into `req.query`; here the handler coerces again.
      const number = (raw: unknown) => (raw === undefined ? 0 : !isNaN(raw as number) ? Number(raw) : 0)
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
}
