// Library download without the download permission: `setup` takes it away through A3's `PATCH /api/users/:id`. Also unit-tested (server/test/libraries/writes.test.ts, 'download').
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../src/types'

const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const books = db.query<{ id: string }, []>("SELECT id FROM libraries WHERE mediaType = 'book'").get()!.id
const userId = db.query<{ id: string }, []>("SELECT id FROM users WHERE username = 'user'").get()!.id
const item = db.query<{ id: string }, []>("SELECT li.id FROM libraryItems li JOIN books b ON b.id = li.mediaId WHERE b.title = 'Book 1'").get()!.id
db.close()

export const cases: ContractCase[] = [
  {
    name: 'libraries: download without the download permission',
    method: 'GET',
    path: `/api/libraries/${books}/download?ids=${item}`,
    as: 'user',
    setup: [{ method: 'PATCH', path: `/api/users/${userId}`, as: 'admin', body: { permissions: { download: false } } }]
  },
  { name: 'libraries: download without the permission and without ids (403, not 400)', method: 'GET', path: `/api/libraries/${books}/download`, as: 'user', setup: [{ method: 'PATCH', path: `/api/users/${userId}`, as: 'admin', body: { permissions: { download: false } } }] }
]
