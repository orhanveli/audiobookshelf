// Never loaded (`cases/pending/` is not discovered): each needs behaviour that is Plan 2 scope or a recorded deviation (server/porting/libraries.md).
// Move a case into a file under `contract/cases/` when its route exists / the deviation is closed.
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../../src/types'

const db = new Database(path.resolve(import.meta.dir, '../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const books = db.query<{ id: string }, []>("SELECT id FROM libraries WHERE mediaType = 'book'").get()!.id
db.close()

export const librariesPending: ContractCase[] = [
  // Legacy also registers POST on /libraries and PATCH, DELETE on /libraries/:id, so Express answers
  // `Allow: GET,HEAD,POST` and `GET,HEAD,PATCH,DELETE`; this server lists only the routes it has (`GET,HEAD`).
  // Both match once the write routes are ported, registered in legacy order.
  { name: 'libraries: OPTIONS list as user', method: 'OPTIONS', path: '/api/libraries', as: 'user' },
  { name: 'libraries: OPTIONS one as user', method: 'OPTIONS', path: `/api/libraries/${books}`, as: 'user' },
  // Legacy's `router.get(/^\/libraries/, apiCacheManager.middleware)` is a route: OPTIONS is 200 `Allow: GET,HEAD` on any path starting with /libraries.
  { name: 'libraries: OPTIONS unknown sub-path as user', method: 'OPTIONS', path: `/api/libraries/${books}/nope`, as: 'user' },
  // Express routes ignore path case (no `caseSensitive`); Hono's do not. See server/porting/libraries.md (R22).
  { name: 'libraries: list, mixed-case path', method: 'GET', path: '/api/Libraries', as: 'user' },
  // Plan 2's libraries worker: stats come from libraryItemsBookFilters / libraryItemsPodcastFilters.
  { name: 'libraries: list include=stats', method: 'GET', path: '/api/libraries?include=stats', as: 'user' },
  { name: 'libraries: get include=filterdata', method: 'GET', path: `/api/libraries/${books}?include=filterdata`, as: 'user' },
  // qs parses `limit[]=-1` to an array; Number(['-1']) is -1, so legacy answers 400 (here 200, see deviations).
  { name: 'libraries: get, limit[] array form', method: 'GET', path: `/api/libraries/${books}?limit[]=-1`, as: 'user' }
]
