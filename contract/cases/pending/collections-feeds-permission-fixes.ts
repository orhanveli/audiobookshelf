import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../../src/types'

// Intended deviations, not pending ports: legacy shows these books, the new server hides them (porting/collections-feeds.md,
// "Collection books a user may see"). The fixed behaviour is unit-pinned in server/test/collections-feeds/collections.test.ts.
// The cases need an allow-list user: the setup turns `tagged` into one through A3's `PATCH /api/users/:id`, so they cannot run before
// A3 is merged, and after that they show the intended diff (Book Solo, untagged, is in legacy's body only).
const db = new Database(path.resolve(import.meta.dir, '../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const fixture = db.query<{ id: string }, []>("SELECT id FROM collections WHERE name = 'Fixture Collection'").get()!.id
const booksLibrary = db.query<{ id: string }, []>("SELECT id FROM libraries WHERE mediaType = 'book'").get()!.id
const tagged = db.query<{ id: string }, []>("SELECT id FROM users WHERE username = 'tagged'").get()!.id
db.close()

const allowList = [
  {
    method: 'PATCH' as const,
    path: `/api/users/${tagged}`,
    as: 'root' as const,
    body: { permissions: { accessAllTags: false, selectedTagsNotAccessible: false, itemTagsSelected: ['adult'], accessExplicitContent: true } }
  }
]

export const cases: ContractCase[] = [
  { name: 'collections: get fixture collection as an allow-list user', method: 'GET', path: `/api/collections/${fixture}`, as: 'tagged', setup: allowList },
  { name: 'collections: list as an allow-list user', method: 'GET', path: '/api/collections', as: 'tagged', setup: allowList },
  { name: 'collections: library list as an allow-list user', method: 'GET', path: `/api/libraries/${booksLibrary}/collections`, as: 'tagged', setup: allowList }
]
