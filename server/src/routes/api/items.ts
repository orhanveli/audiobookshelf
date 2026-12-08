import { Hono } from 'hono'
import type { AppEnv } from '../../app'
import type { AppDeps } from '../../deps'
import { json } from '../../http/json'
import { requireLibraryItem } from '../../http/library-item'
import { errorPage } from '../../http/not-found'
import { qsQuery } from '../../http/query'
import { sendStatus } from '../../http/send-status'

/** A2 items: `/items`, `/authors`, `/series`, `/cache`, `/upload` and the item files and covers. Pre-mounted in `routes/api/index.ts` (S4); the area adds its routes here. */
export function itemRoutes(deps: AppDeps): Hono<AppEnv> {
  return new Hono<AppEnv>()
    .post('/items/batch/get', async (c) => {
      const result = await deps.areas.items.read.batchGet(c.get('user')!, c.get('body').libraryItemIds)
      if (!('status' in result)) return json(c, result)
      return result.message ? c.body(result.message, result.status, { 'content-type': 'text/html; charset=utf-8' }) : sendStatus(c, result.status)
    })
    .get('/items/:id', requireLibraryItem, async (c) => {
      const { expanded, include, episode } = qsQuery(c)
      // Legacy calls `.split` on an array or object `include` and the rejected promise never answers (porting/items.md).
      if (include && typeof include !== 'string') return errorPage(c, 500, 'Internal Server Error')
      const query = { expanded, include: typeof include === 'string' ? include : undefined, episode }
      return json(c, await deps.areas.items.read.findOne(c.get('user')!, c.get('libraryItem')!, query))
    })
}
