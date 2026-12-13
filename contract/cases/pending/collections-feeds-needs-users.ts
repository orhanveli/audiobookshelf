import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../../src/types'

// Parity cases (not deviations) that need A3's `PATCH /api/users/:id` in their setup. Move them into contract/cases/collections.ts
// once A3 is merged. Until then test/collections-feeds/collections.test.ts covers the 403 with a permission written directly.
const db = new Database(path.resolve(import.meta.dir, '../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const one = (query: string, ...params: string[]) => db.query<{ id: string }, string[]>(query).get(...params)!.id
const podcastsLibrary = one('SELECT id FROM libraries WHERE mediaType = ?', 'podcast')
const restricted = one('SELECT id FROM users WHERE username = ?', 'restricted') // book library only
const podcast = one("SELECT id FROM libraryItems WHERE mediaType = 'podcast'")
db.close()

export const cases: ContractCase[] = [
  {
    name: 'collections: create in an inaccessible library (403)',
    method: 'POST',
    path: '/api/collections',
    as: 'restricted',
    body: { name: 'Nope', libraryId: podcastsLibrary, books: [podcast] },
    setup: [{ method: 'PATCH', path: `/api/users/${restricted}`, as: 'root', body: { permissions: { update: true } } }],
    mutates: true,
    dbTables: ['collections', 'collectionBooks']
  }
]
