// Never loaded (`cases/pending/` is not discovered): A2 item cases that need A3's users routes for their `setup`.
// Move them into `contract/cases/items-write.ts` once `PATCH /api/users/:id` is on feat/modernize-stack.
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../../src/types'

const db = new Database(path.resolve(import.meta.dir, '../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const itemId = (title: string) => db.query<{ id: string }, [string]>('SELECT id FROM libraryItems WHERE title = ?').get(title)!.id
const ebook = itemId('Ebook Only')
const book1 = itemId('Book 1')
const tagged = db.query<{ id: string }, []>("SELECT id FROM users WHERE username = 'tagged'").get()!.id
const userId = (name: string) => db.query<{ id: string }, [string]>('SELECT id FROM users WHERE username = ?').get(name)!.id
const authorOne = db.query<{ id: string }, []>("SELECT id FROM authors WHERE name = 'Author One'").get()!.id
const seriesA = db.query<{ id: string }, []>("SELECT id FROM series WHERE name = 'Series A'").get()!.id
const podcasts = db.query<{ id: string }, []>("SELECT id FROM libraries WHERE name = 'Podcasts'").get()!.id
db.close()

// A2.5: `restricted` is moved to the Podcasts library only, so every author and series (all in Books) is in an inaccessible
// library: 404, not 403. `user` gets `update` but not `upload`, so the 403 is `uploadImage`'s own check. Move these into
// `contract/cases/authors.ts` and `series.ts` with the others. Unit-pinned in `server/test/items/authors.test.ts`.
const podcastsOnly = [{ method: 'PATCH' as const, path: `/api/users/${userId('restricted')}`, as: 'root' as const, body: { permissions: { accessAllLibraries: false }, librariesAccessible: [podcasts] } }]
const updateOnly = [{ method: 'PATCH' as const, path: `/api/users/${userId('user')}`, as: 'root' as const, body: { permissions: { update: true, upload: false } } }]
export const authorsSeriesNeedsUsers: ContractCase[] = [
  { name: 'authors: get an author in an inaccessible library as restricted (404)', method: 'GET', path: `/api/authors/${authorOne}?include=items`, as: 'restricted', setup: podcastsOnly, mutates: true },
  { name: 'series: get a series in an inaccessible library as restricted (404)', method: 'GET', path: `/api/series/${seriesA}`, as: 'restricted', setup: podcastsOnly, mutates: true },
  { name: 'authors: upload image with update but without upload (403) as user', method: 'POST', path: `/api/authors/${authorOne}/image`, as: 'user', setup: updateOnly, mutates: true, body: { url: 'http://x/a.jpg' } }
]

// `tagged` cannot see Book 1 (tag `adult`); root gives it `update` and `delete` first, so the 403 is the batch access check
// (`ensureUserCanAccessLibraryItemsForBatch`), not the permission check. Nothing is written.
const grant = [{ method: 'PATCH' as const, path: `/api/users/${tagged}`, as: 'root' as const, body: { permissions: { update: true, delete: true } } }]

export const itemsNeedsUsers: ContractCase[] = [
  {
    name: 'items: batch update with a hidden id as tagged with update (403)',
    method: 'POST',
    path: '/api/items/batch/update',
    as: 'tagged',
    setup: grant,
    mutates: true,
    body: [
      { id: ebook, mediaPayload: { tags: ['x'] } },
      { id: book1, mediaPayload: { tags: ['x'] } }
    ]
  },
  { name: 'items: batch delete with a hidden id as tagged with delete (403)', method: 'POST', path: '/api/items/batch/delete', as: 'tagged', setup: grant, mutates: true, body: { libraryItemIds: [ebook, book1] } }
]
