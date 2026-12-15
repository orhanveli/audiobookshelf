import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { Actor, ContractCase, ContractRequest } from '../src/types'

// Ids come from the committed fixture so a rebuilt fixture keeps the cases valid.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const libraryOf = (mediaType: string) => db.query<{ id: string }, [string]>('SELECT id FROM libraries WHERE mediaType = ?').get(mediaType)!.id
const collectionNamed = (name: string) => db.query<{ id: string }, [string]>('SELECT id FROM collections WHERE name = ?').get(name)!.id
const itemTitled = (title: string) => db.query<{ id: string }, [string]>('SELECT li.id FROM libraryItems li JOIN books b ON b.id = li.mediaId WHERE b.title = ?').get(title)!.id
const booksLibrary = libraryOf('book')
const podcastsLibrary = libraryOf('podcast')
const fixture = collectionNamed('Fixture Collection') // Book 1 (tag `adult`), then Book Solo (explicit)
const empty = collectionNamed('Empty Collection')
const book1 = itemTitled('Book 1')
const solo = itemTitled('Book Solo')
const ebook = itemTitled('Ebook Only')
const podcast = db.query<{ id: string }, []>("SELECT id FROM libraryItems WHERE mediaType = 'podcast'").get()!.id
const restricted = db.query<{ id: string }, []>("SELECT id FROM users WHERE username = 'restricted'").get()!.id // book library only
db.close()

const unknown = '00000000-0000-4000-8000-000000000000'
const actors: Actor[] = ['root', 'admin', 'user', 'restricted', 'guest', 'tagged', 'apikey', 'anon']

const read = (name: string, urlPath: string, as: Actor): ContractCase => ({ name: `collections: ${name}`, method: 'GET', path: urlPath, as })

// Writes share one server pair and run in order (pairGroup), each comparing both tables afterwards.
const dbTables = ['collections', 'collectionBooks']
// A collection's `updatedAt` / `lastUpdate` is the time of the write on each server; once written it differs in every later case.
const stamps = ['/collections/0/updatedAt', '/collections/1/updatedAt', '/lastUpdate']
function bookRows(columns: string[], from = 2): string[] {
  return Array.from({ length: 12 }, (_, i) => columns.map((col) => `/collectionBooks/${from + i}/${col}`)).flat()
}
// Rows created by a write: random uuid and the insert time on each server. The fixture's own two rows (0 and 1) stay compared
// until the final delete shifts every row (`from` 0 there).
const createdBooks = bookRows(['id', 'createdAt'])
const write = (name: string, method: ContractRequest['method'], urlPath: string, as: Actor, body?: unknown, allow: string[] = []): ContractCase => ({
  name: `collections: ${name}`,
  method,
  path: urlPath,
  as,
  ...(body === undefined ? {} : { body }),
  mutates: true,
  pairGroup: 'collections',
  dbTables,
  allow: [...stamps, ...createdBooks, ...allow]
})

// The two collections created near the end of the group, as rows 2 and 3 of `collections` (random id, insert time).
const createdCollections = [2, 3].flatMap((i) => [`/collections/${i}/id`, `/collections/${i}/createdAt`, `/collections/${i}/updatedAt`])
// Their books carry the new collection id.
const createdLinks = bookRows(['collectionId'])
const createdResponse = ['/id', '/lastUpdate', '/createdAt']

const openFeed = [{ method: 'POST' as const, path: `/api/feeds/collection/${fixture}/open`, as: 'root' as const, body: { serverAddress: 'http://localhost:3333', slug: 'collection-feed' } }]
const feedStamps = ['/rssFeed/id', '/rssFeed/createdAt', '/rssFeed/updatedAt', '/rssFeed/entityUpdatedAt']

export const cases: ContractCase[] = [
  // GET /collections: every collection of an accessible library; books the user may not see are dropped, and a collection whose books are all hidden is left out.
  ...actors.map((as) => read(`list as ${as}`, '/api/collections', as)),
  // GET /collections/:id: `tagged` sees neither book (tag `adult`, explicit), so the collection is a 404.
  ...actors.map((as) => read(`get fixture collection as ${as}`, `/api/collections/${fixture}`, as)),
  read('get collection without books as user', `/api/collections/${empty}`, 'user'),
  read('get collection without books as tagged', `/api/collections/${empty}`, 'tagged'),
  read('get with include=rssfeed (no feed) as admin', `/api/collections/${fixture}?include=rssfeed`, 'admin'),
  read('get with include=rssfeed,other as user', `/api/collections/${fixture}?include=rssfeed,other`, 'user'),
  read('get unknown as user (404)', `/api/collections/${unknown}`, 'user'),
  read('get unknown as restricted (404)', `/api/collections/${unknown}`, 'restricted'),

  // GET /libraries/:id/collections: library middleware, then the same list with the paging fields as numbers.
  ...actors.map((as) => read(`library list as ${as}`, `/api/libraries/${booksLibrary}/collections`, as)),
  read('library list, limit=1 page=0', `/api/libraries/${booksLibrary}/collections?limit=1&page=0`, 'admin'),
  read('library list, limit=1 page=1', `/api/libraries/${booksLibrary}/collections?limit=1&page=1`, 'admin'),
  read('library list, limit=abc (coerced to 0 by the middleware: no paging)', `/api/libraries/${booksLibrary}/collections?limit=abc`, 'admin'),
  read('library list, limit[]=1 (Number of a one-entry array)', `/api/libraries/${booksLibrary}/collections?limit[]=1`, 'admin'),
  read('library list, include=rssfeed', `/api/libraries/${booksLibrary}/collections?include=rssfeed`, 'admin'),
  read('library list, include trimmed and lower-cased', `/api/libraries/${booksLibrary}/collections?include=%20RSSFeed%20,,Other`, 'admin'),
  read('library list, sort desc filter minified echoed', `/api/libraries/${booksLibrary}/collections?sort=name&desc=1&filter=x&minified=1`, 'user'),
  read('library list, desc=0 minified=0', `/api/libraries/${booksLibrary}/collections?desc=0&minified=0`, 'user'),
  read('library list, podcast library as admin (none)', `/api/libraries/${podcastsLibrary}/collections`, 'admin'),
  read('library list, podcast library as restricted (403)', `/api/libraries/${podcastsLibrary}/collections`, 'restricted'),
  read('library list, unknown library (404)', `/api/libraries/${unknown}/collections`, 'user'),
  read('library list, limit=-1 (400)', `/api/libraries/${booksLibrary}/collections?limit=-1`, 'user'),

  // PATCH /collections/:id
  write('update as user without update permission (403)', 'PATCH', `/api/collections/${fixture}`, 'user', { name: 'Nope' }),
  write('update unknown as admin (404)', 'PATCH', `/api/collections/${unknown}`, 'admin', { name: 'Nope' }),
  write('update unknown as user (404 before the permission check)', 'PATCH', `/api/collections/${unknown}`, 'user', { name: 'Nope' }),
  write('update with nothing to change', 'PATCH', `/api/collections/${fixture}`, 'admin', { name: 'Fixture Collection', description: 'Contract fixture collection' }),
  write('update name (tags stripped) and description', 'PATCH', `/api/collections/${fixture}`, 'admin', { name: '<b>Renamed</b> &amp; more', description: 'New description' }),
  write('update with a non-string name (ignored)', 'PATCH', `/api/collections/${fixture}`, 'admin', { name: 5 }),
  write('update description to null', 'PATCH', `/api/collections/${fixture}`, 'root', { description: null }),
  write('update reorders books', 'PATCH', `/api/collections/${fixture}`, 'admin', { books: [solo, book1] }),
  write('update reorder, ids not in the collection sort first', 'PATCH', `/api/collections/${fixture}`, 'admin', { books: [solo, unknown] }),
  write('update reorder with the same order (no change)', 'PATCH', `/api/collections/${fixture}`, 'admin', { books: [book1, solo] }),
  write('update with an empty books array', 'PATCH', `/api/collections/${fixture}`, 'admin', { books: [] }),

  // POST /collections/:id/book
  write('add book as user (403)', 'POST', `/api/collections/${empty}/book`, 'user', { id: ebook }),
  write('add book to unknown collection (404)', 'POST', `/api/collections/${unknown}/book`, 'admin', { id: ebook }),
  write('add unknown book (404)', 'POST', `/api/collections/${empty}/book`, 'admin', { id: unknown }),
  write('add book without an id (404)', 'POST', `/api/collections/${empty}/book`, 'admin', {}),
  write('add book with a number id (404)', 'POST', `/api/collections/${empty}/book`, 'admin', { id: 5 }),
  write('add book from another library (400)', 'POST', `/api/collections/${empty}/book`, 'admin', { id: podcast }),
  write('add book', 'POST', `/api/collections/${empty}/book`, 'admin', { id: ebook }),
  write('add book already in the collection (400)', 'POST', `/api/collections/${empty}/book`, 'admin', { id: ebook }),
  write('add second book', 'POST', `/api/collections/${empty}/book`, 'root', { id: book1 }),

  // DELETE /collections/:id/book/:bookId (needs update, not delete)
  write('remove book as user (403)', 'DELETE', `/api/collections/${empty}/book/${ebook}`, 'user', undefined),
  write('remove unknown book (404)', 'DELETE', `/api/collections/${empty}/book/${unknown}`, 'admin', undefined),
  write('remove book not in the collection', 'DELETE', `/api/collections/${empty}/book/${solo}`, 'admin', undefined),
  write('remove first book (reorders the rest)', 'DELETE', `/api/collections/${empty}/book/${ebook}`, 'admin', undefined),

  // POST /collections/:id/batch/add
  write('batch add as guest (403)', 'POST', `/api/collections/${empty}/batch/add`, 'guest', { books: [ebook] }),
  write('batch add without books (400)', 'POST', `/api/collections/${empty}/batch/add`, 'admin', { books: [] }),
  write('batch add non-string ids only (400)', 'POST', `/api/collections/${empty}/batch/add`, 'admin', { books: [1, null, ''] }),
  write('batch add, no book of this library (400)', 'POST', `/api/collections/${empty}/batch/add`, 'admin', { books: [podcast, unknown] }),
  write('batch add, every book already in it', 'POST', `/api/collections/${empty}/batch/add`, 'admin', { books: [book1] }),
  write('batch add', 'POST', `/api/collections/${empty}/batch/add`, 'admin', { books: [solo, book1, ebook, podcast] }),

  // POST /collections/:id/batch/remove
  write('batch remove without books (500, legacy quirk)', 'POST', `/api/collections/${empty}/batch/remove`, 'admin', { books: [] }),
  write('batch remove without a body (500, legacy quirk)', 'POST', `/api/collections/${empty}/batch/remove`, 'admin', undefined),
  write('batch remove unknown ids (no change)', 'POST', `/api/collections/${empty}/batch/remove`, 'admin', { books: [unknown] }),
  write('batch remove', 'POST', `/api/collections/${empty}/batch/remove`, 'admin', { books: [book1, unknown] }),

  // POST /collections
  write('create as guest (403)', 'POST', '/api/collections', 'guest', { name: 'Nope', libraryId: booksLibrary, books: [book1] }),
  write('create as user (403)', 'POST', '/api/collections', 'user', { name: 'Nope', libraryId: booksLibrary, books: [book1] }),
  write('create without a name (400)', 'POST', '/api/collections', 'admin', { libraryId: booksLibrary, books: [book1] }),
  write('create with a name that is only tags (400)', 'POST', '/api/collections', 'admin', { name: '<i></i>', libraryId: booksLibrary, books: [book1] }),
  write('create without a library (400)', 'POST', '/api/collections', 'admin', { name: 'Nope', books: [book1] }),
  write('create with a non-string description (400)', 'POST', '/api/collections', 'admin', { name: 'Nope', libraryId: booksLibrary, description: 5, books: [book1] }),
  write('create without books (400)', 'POST', '/api/collections', 'admin', { name: 'Nope', libraryId: booksLibrary, books: [] }),
  write('create with an unknown book (400)', 'POST', '/api/collections', 'admin', { name: 'Nope', libraryId: booksLibrary, books: [book1, unknown] }),
  write('create with a book twice (400)', 'POST', '/api/collections', 'admin', { name: 'Nope', libraryId: booksLibrary, books: [book1, book1] }),
  write('create with a book of another library (400)', 'POST', '/api/collections', 'admin', { name: 'Nope', libraryId: podcastsLibrary, books: [book1] }),
  write('create in an unknown library (400)', 'POST', '/api/collections', 'root', { name: 'Nope', libraryId: unknown, books: [book1] }),
  // Sequelize builds `libraryId IN (...)` from an array: the books are found, then the create fails inside legacy's transaction.
  write('create with an array libraryId (500)', 'POST', '/api/collections', 'admin', { name: 'Nope', libraryId: [booksLibrary], books: [book1] }),
  write('create with an array libraryId that matches nothing (400)', 'POST', '/api/collections', 'admin', { name: 'Nope', libraryId: [unknown], books: [book1] }),
  write('create', 'POST', '/api/collections', 'admin', { name: 'New &amp; <b>Shiny</b>', libraryId: booksLibrary, description: 'Made by a case', books: [solo, book1, null, 3] }, [...createdResponse, ...createdCollections, ...createdLinks]),
  write('create a second one without description', 'POST', '/api/collections', 'root', { name: 'Second', libraryId: booksLibrary, books: [ebook] }, [...createdResponse, ...createdCollections, ...createdLinks]),
  // Reads inside the group (mutates keeps them on this pair) see the new collections; the order of the list is part of the contract.
  {
    ...write('list after creates as admin', 'GET', '/api/collections', 'admin'),
    allow: [...stamps, ...createdCollections, ...createdBooks, ...createdLinks, ...[0, 1, 2, 3].flatMap((i) => [`/collections/${i}/id`, `/collections/${i}/lastUpdate`, `/collections/${i}/createdAt`])]
  },
  {
    ...write('library list after creates as tagged', 'GET', `/api/libraries/${booksLibrary}/collections`, 'tagged'),
    allow: [...stamps, ...createdCollections, ...createdBooks, ...createdLinks, ...[0, 1, 2, 3].flatMap((i) => [`/results/${i}/id`, `/results/${i}/lastUpdate`, `/results/${i}/createdAt`])]
  },

  // DELETE /collections/:id (needs delete: the fixture admin has none)
  write('delete as admin without delete permission (403)', 'DELETE', `/api/collections/${fixture}`, 'admin', undefined, [...createdCollections, ...createdLinks]),
  write('delete unknown as root (404)', 'DELETE', `/api/collections/${unknown}`, 'root', undefined, [...createdCollections, ...createdLinks]),
  // The deleted fixture collection was row 0: the created ones are rows 1 and 2 now.
  write('delete', 'DELETE', `/api/collections/${fixture}`, 'root', undefined, [...createdCollections.map((p) => p.replace(/^\/collections\/(\d)/, (_, i) => `/collections/${Number(i) - 1}`)), ...bookRows(['id', 'createdAt', 'collectionId'], 0)]),

  // With a collection feed (opened by the setup on each server: random ids and the open time).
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
  },

  // `restricted` (book library only) gets `update` first (A3's PATCH /users/:id), so the 403 is the library access check
  {
    name: 'collections: create in an inaccessible library (403)',
    method: 'POST',
    path: '/api/collections',
    as: 'restricted',
    body: { name: 'Nope', libraryId: podcastsLibrary, books: [podcast] },
    setup: [{ method: 'PATCH', path: `/api/users/${restricted}`, as: 'root', body: { permissions: { update: true } } }],
    mutates: true,
    dbTables
  }
]
