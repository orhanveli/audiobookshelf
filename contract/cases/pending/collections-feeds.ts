import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../../src/types'

// Collection cases that need a feed on a collection: opening one is `POST /api/feeds/collection/:id/open` (A5.3). Move them into
// contract/cases/collections.ts with A5.3. Until then `test/collections-feeds/collections.test.ts` covers both with a feed row written directly.
const db = new Database(path.resolve(import.meta.dir, '../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const fixture = db.query<{ id: string }, []>("SELECT id FROM collections WHERE name = 'Fixture Collection'").get()!.id
const booksLibrary = db.query<{ id: string }, []>("SELECT id FROM libraries WHERE mediaType = 'book'").get()!.id
db.close()

const openFeed = [{ method: 'POST' as const, path: `/api/feeds/collection/${fixture}/open`, as: 'root' as const, body: { serverAddress: 'http://localhost:3333', slug: 'collection-feed' } }]
// The feed is opened by the setup on each server: random ids and the open time.
const feedStamps = ['/rssFeed/id', '/rssFeed/createdAt', '/rssFeed/updatedAt', '/rssFeed/entityUpdatedAt']

export const cases: ContractCase[] = [
  { name: 'collections: get with include=rssfeed (open feed)', method: 'GET', path: `/api/collections/${fixture}?include=rssfeed`, as: 'user', setup: openFeed, allow: feedStamps },
  {
    name: 'collections: library list with include=rssfeed (open feed)',
    method: 'GET',
    path: `/api/libraries/${booksLibrary}/collections?include=rssfeed`,
    as: 'user',
    setup: openFeed,
    allow: [0, 1].flatMap((i) => feedStamps.map((p) => `/results/${i}${p}`))
  },
  {
    name: 'collections: delete closes the collection feed',
    method: 'DELETE',
    path: `/api/collections/${fixture}`,
    as: 'root',
    setup: openFeed,
    mutates: true,
    dbTables: ['collections', 'collectionBooks', 'feeds', 'feedEpisodes']
  }
]
