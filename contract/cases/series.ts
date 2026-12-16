import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { Actor, ContractCase } from '../src/types'

// Series A holds only Book 1 (tag `adult`): `tagged` sees no book of it (404). `user` has progress on fixture books. The series has
// no feed, so `rssFeed` is null.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const seriesA = db.query<{ id: string }, []>("SELECT id FROM series WHERE name = 'Series A'").get()!.id
const restricted = db.query<{ id: string }, []>("SELECT id FROM users WHERE username = 'restricted'").get()!.id
const podcasts = db.query<{ id: string }, []>("SELECT id FROM libraries WHERE name = 'Podcasts'").get()!.id
db.close()

const unknown = '00000000-0000-4000-8000-000000000000'
const actors: Actor[] = ['root', 'admin', 'user', 'restricted', 'guest', 'tagged', 'apikey', 'anon']
const series = (id: string, query = '') => `/api/series/${id}${query}`

export const cases: ContractCase[] = [
  // GET /series/:id (SeriesController.middleware: 404 for unknown, inaccessible library, or no accessible book)
  ...actors.map((as): ContractCase => ({ name: `series: get Series A with progress and rssfeed as ${as}`, method: 'GET', path: series(seriesA, '?include=progress,rssfeed'), as })),
  { name: 'series: get Series A without include as user', method: 'GET', path: series(seriesA), as: 'user' },
  { name: 'series: get Series A with spaced and empty includes as user', method: 'GET', path: series(seriesA, '?include=%20progress%20,,rssfeed'), as: 'user' },
  { name: 'series: get unknown series (404) as user', method: 'GET', path: series(unknown), as: 'user' },
  { name: 'series: get non-UUID series (404) as user', method: 'GET', path: series('nope'), as: 'user' },

  // PATCH /series/:id (no accessible book 404 before canUpdate 403)
  { name: 'series: patch as guest (403)', method: 'PATCH', path: series(seriesA), as: 'guest', body: { name: 'X' } },
  { name: 'series: patch as user (403)', method: 'PATCH', path: series(seriesA), as: 'user', body: { name: 'X' } },
  { name: 'series: patch as tagged (404)', method: 'PATCH', path: series(seriesA), as: 'tagged', body: { name: 'X' } },
  { name: 'series: patch unknown series (404) as admin', method: 'PATCH', path: series(unknown), as: 'admin', body: { name: 'X' } },
  { name: 'series: patch with a non-string name (400) as admin', method: 'PATCH', path: series(seriesA), as: 'admin', body: { name: 5, description: null } },
  { name: 'series: patch with an empty body (400) as admin', method: 'PATCH', path: series(seriesA), as: 'admin', body: {} },
  { name: 'series: patch with the same values (no write) as admin', method: 'PATCH', path: series(seriesA), as: 'admin', body: { name: 'Series A' }, mutates: true, dbTables: ['series'] },
  {
    name: 'series: patch name and description as admin',
    method: 'PATCH',
    path: series(seriesA),
    as: 'admin',
    body: { name: 'The Series', description: '<b>kept as is</b>', libraryId: 'x' },
    mutates: true,
    dbTables: ['series'],
    // `updatedAt` is the write time on each server
    allow: ['/series/0/updatedAt', '/updatedAt']
  },

  // `restricted` moved to the Podcasts library only (A3's PATCH /users/:id), so Series A (Books) is in an inaccessible library: 404
  {
    name: 'series: get a series in an inaccessible library as restricted (404)',
    method: 'GET',
    path: series(seriesA),
    as: 'restricted',
    setup: [{ method: 'PATCH', path: `/api/users/${restricted}`, as: 'root', body: { permissions: { accessAllLibraries: false }, librariesAccessible: [podcasts] } }],
    mutates: true
  }
]
