import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { Actor, ContractCase } from '../src/types'

// Ids come from the committed fixture so a rebuilt fixture keeps the cases valid.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const itemId = (title: string) => db.query<{ id: string }, [string]>('SELECT id FROM libraryItems WHERE title = ?').get(title)!.id
const book1 = itemId('Book 1') // series A, no cover, tagged `adult`: hidden from `tagged`
const bookSolo = itemId('Book Solo') // explicit, has a cover, no series
const authorTwo = db.query<{ id: string }, []>("SELECT id FROM authors WHERE name = 'Author Two'").get()!.id
const libraryId = (name: string) => db.query<{ id: string }, [string]>('SELECT id FROM libraries WHERE name = ?').get(name)!.id
const podcastsLibrary = libraryId('Podcasts')
const booksLibrary = libraryId('Books')
db.close()

// Matching goes to a custom provider created in setup at the stub (`contract/stubs/metadata.ts`), never to a public host: every
// case that reaches a provider names it in the body, since the fixture libraries use `google`.
const setup: ContractCase['setup'] = [{ method: 'POST', path: '/api/custom-metadata-providers', as: 'admin', body: { name: 'Stub', url: '{{stubOrigin}}/metadata', mediaType: 'book' } }]
const provider = 'custom-{{setup.0.provider.id}}'
const matchAllSetup: ContractCase['setup'] = [...setup!, { method: 'PATCH', path: `/api/libraries/${booksLibrary}`, as: 'admin', body: { provider } }]
const MATCH_TABLES = ['books', 'authors', 'bookAuthors', 'series', 'bookSeries', 'libraryItems']
const metadataJson = (id: string) => `<METADATA>/items/${id}/metadata.json`

// Written at the time of the request on each server: the item's and the book's `updatedAt`, and the rows a match creates.
const stamped = ['/libraryItem/updatedAt', '/libraryItem/media/updatedAt']
const libraryItemRow = (i: number) => [`/libraryItems/${i}/updatedAt`]
const bookRow = (i: number) => [`/books/${i}/updatedAt`]
const createdRow = (table: string, i: number, extra: string[] = []) => [`/${table}/${i}/id`, `/${table}/${i}/createdAt`, `/${table}/${i}/updatedAt`, ...extra.map((k) => `/${table}/${i}/${k}`)]

const match = (name: string, id: string, body: Record<string, unknown>, extra: Partial<ContractCase> = {}): ContractCase => ({
  name: `match: ${name}`,
  method: 'POST',
  path: `/api/items/${id}/match`,
  as: 'admin',
  body: { provider, ...body },
  setup,
  mutates: true,
  dbTables: MATCH_TABLES,
  files: [metadataJson(id)],
  ...extra
})

// Not `apikey`: that actor is the admin user, so it is never denied; its cases are written out below.
const actorsDenied: Actor[] = ['user', 'restricted', 'guest', 'tagged']

export const cases: ContractCase[] = [
  // POST /items/:id/match
  match(
    'Book Solo, defaults (only empty details, series added)',
    bookSolo,
    {},
    {
      allow: [
        ...stamped,
        '/libraryItem/media/metadata/series/0/id', // created series
        ...libraryItemRow(1),
        ...bookRow(0),
        ...createdRow('series', 1),
        ...createdRow('bookSeries', 1, ['seriesId'])
      ]
    }
  ),
  match(
    'Book Solo, overrideDetails (authors replaced, emptied author removed)',
    bookSolo,
    { overrideDetails: true },
    {
      allow: [
        ...stamped,
        '/libraryItem/media/metadata/authors/0/id',
        '/libraryItem/media/metadata/authors/1/id',
        '/libraryItem/media/metadata/series/0/id',
        ...libraryItemRow(1),
        ...bookRow(0),
        ...createdRow('authors', 2),
        ...createdRow('authors', 3),
        ...createdRow('bookAuthors', 2, ['authorId']),
        ...createdRow('bookAuthors', 3, ['authorId']),
        ...createdRow('series', 1),
        ...createdRow('bookSeries', 1, ['seriesId'])
      ]
    }
  ),
  match(
    'Book 1, overrideDetails (series replaced, emptied series removed)',
    book1,
    { overrideDetails: true },
    {
      allow: [
        ...stamped,
        '/libraryItem/media/metadata/authors/0/id',
        '/libraryItem/media/metadata/authors/1/id',
        '/libraryItem/media/metadata/series/0/id',
        ...libraryItemRow(3),
        ...bookRow(2),
        ...createdRow('authors', 3), // Author One keeps its row: its image
        ...createdRow('authors', 4),
        ...createdRow('bookAuthors', 2, ['authorId']),
        ...createdRow('bookAuthors', 3, ['authorId']),
        ...createdRow('series', 0),
        ...createdRow('bookSeries', 0, ['seriesId'])
      ]
    }
  ),
  // Book 1 has no cover: the match downloads the stub's, which SSRF allows only with the whitelist
  match(
    'Book 1, cover downloaded from a whitelisted loopback url',
    book1,
    { overrideCover: false },
    {
      env: { SSRF_REQUEST_FILTER_WHITELIST: '127.0.0.1' },
      files: [metadataJson(book1), `<METADATA>/items/${book1}/cover.jpg`],
      allow: [...stamped, ...libraryItemRow(3), ...bookRow(2)]
    }
  ),
  match('Book 1, cover url refused by SSRF', book1, {}, { allow: [...stamped, ...libraryItemRow(3), ...bookRow(2)] }),
  match(
    'title, author and isbn overrides reach the provider',
    bookSolo,
    { title: 'Other Title', author: 'Other Author', isbn: '123', overrideCover: true },
    {
      allow: [...stamped, '/libraryItem/media/metadata/series/0/id', ...libraryItemRow(1), ...bookRow(0), ...createdRow('series', 1), ...createdRow('bookSeries', 1, ['seriesId'])]
    }
  ),
  match('non-string overrides are ignored', bookSolo, { title: 5, author: ['x'] }, { allow: [...stamped, '/libraryItem/media/metadata/series/0/id', ...libraryItemRow(1), ...bookRow(0), ...createdRow('series', 1), ...createdRow('bookSeries', 1, ['seriesId'])] }),
  // No match: an unknown custom provider answers no results, nothing is written
  { name: 'match: unknown custom provider (warning)', method: 'POST', path: `/api/items/${bookSolo}/match`, as: 'root', body: { provider: 'custom-nope' }, mutates: true, dbTables: MATCH_TABLES },
  ...actorsDenied.map((as): ContractCase => ({ name: `match: Book Solo as ${as} (403)`, method: 'POST', path: `/api/items/${bookSolo}/match`, as, body: { provider: 'custom-nope' } })),
  // An admin: allowed, and the unknown custom provider answers no result without a request
  { name: 'match: Book Solo as apikey (admin, unknown custom provider: warning)', method: 'POST', path: `/api/items/${bookSolo}/match`, as: 'apikey', body: { provider: 'custom-nope' }, mutates: true, dbTables: MATCH_TABLES },
  { name: 'match: Book 1 as tagged (403, hidden)', method: 'POST', path: `/api/items/${book1}/match`, as: 'tagged', body: { provider: 'custom-nope' } },
  { name: 'match: unknown item (404)', method: 'POST', path: '/api/items/nope/match', as: 'admin', body: { provider: 'custom-nope' } },
  { name: 'match: as anon', method: 'POST', path: `/api/items/${bookSolo}/match`, as: 'anon', body: { provider: 'custom-nope' } },

  // POST /items/batch/quickmatch: answers before matching (the background match goes to the stub)
  { name: 'match: batch quick match (200)', method: 'POST', path: '/api/items/batch/quickmatch', as: 'admin', body: { libraryItemIds: [bookSolo, book1], options: { provider, overrideDetails: false } }, setup },
  { name: 'match: batch quick match as user (403)', method: 'POST', path: '/api/items/batch/quickmatch', as: 'user', body: { libraryItemIds: [bookSolo] } },
  { name: 'match: batch quick match, no ids (400)', method: 'POST', path: '/api/items/batch/quickmatch', as: 'admin', body: {} },
  { name: 'match: batch quick match, empty ids (400)', method: 'POST', path: '/api/items/batch/quickmatch', as: 'admin', body: { libraryItemIds: [] } },
  { name: 'match: batch quick match, unknown ids (400)', method: 'POST', path: '/api/items/batch/quickmatch', as: 'admin', body: { libraryItemIds: ['nope'] } },
  { name: 'match: batch quick match, no body (400)', method: 'POST', path: '/api/items/batch/quickmatch', as: 'admin' },

  // POST /authors/:id/match: only the permission paths and paths that answer before a request (a match calls Audnexus, a public host; unit-tested on recordings)
  ...actorsDenied.map((as): ContractCase => ({ name: `match: author as ${as} (403)`, method: 'POST', path: `/api/authors/${authorTwo}/match`, as, body: { q: 'Author Two' } })),
  // An admin: allowed; an empty query answers `Author not found` before any Audnexus request
  { name: 'match: author as apikey (admin, empty query: 404)', method: 'POST', path: `/api/authors/${authorTwo}/match`, as: 'apikey', body: { q: '' } },
  { name: 'match: unknown author (404)', method: 'POST', path: '/api/authors/nope/match', as: 'admin', body: { q: 'x' } },
  { name: 'match: author as anon', method: 'POST', path: `/api/authors/${authorTwo}/match`, as: 'anon', body: { q: 'x' } },

  // GET /libraries/:id/matchall: the podcast library ends at once ("not supported for podcasts"); the book library would call google
  { name: 'match: match all on the podcast library (200)', method: 'GET', path: `/api/libraries/${podcastsLibrary}/matchall`, as: 'admin', mutates: true },
  ...actorsDenied.map((as): ContractCase => ({ name: `match: match all as ${as}`, method: 'GET', path: `/api/libraries/${booksLibrary}/matchall`, as })),
  // The `apikey` actor is the admin user, so this one runs a match all: on a pair of its own with the stub provider, never in the shared pair, where the task would still be listed when `misc: tasks` reads GET /tasks
  { name: 'match: match all as apikey', method: 'GET', path: `/api/libraries/${booksLibrary}/matchall`, as: 'apikey', setup: matchAllSetup, mutates: true },
  { name: 'match: match all, unknown library (404)', method: 'GET', path: '/api/libraries/nope/matchall', as: 'admin' },
  // The book library uses its own provider (google in the fixture), so setup points it at the stub first. Only the answer is compared: the matching runs after it (its DB writes are unit-tested in server/test/metadata/quick-match.test.ts).
  { name: 'match: match all on the book library answers 200 at once (admin)', method: 'GET', path: `/api/libraries/${booksLibrary}/matchall`, as: 'admin', setup: matchAllSetup, mutates: true },
  { name: 'match: match all on the book library (root)', method: 'GET', path: `/api/libraries/${booksLibrary}/matchall`, as: 'root', setup: matchAllSetup, mutates: true }
]
