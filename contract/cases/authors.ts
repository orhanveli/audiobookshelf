import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { Actor, ContractCase } from '../src/types'

// All three authors are in the Books library. Author One: Book 1 (Series A, tag `adult`, hidden from `tagged`) and an image in
// <METADATA>/authors. Author Two: Book Solo. Author Three: Ebook Only. `storeMetadataWithItem` is off, so `saveMetadataFile`
// writes <METADATA>/items/<id>/metadata.json. Only root has `delete`; root and admin have `update` and `upload`.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const authorId = (name: string) => db.query<{ id: string }, [string]>('SELECT id FROM authors WHERE name = ?').get(name)!.id
const itemId = (title: string) => db.query<{ id: string }, [string]>('SELECT id FROM libraryItems WHERE title = ?').get(title)!.id
const one = authorId('Author One')
const two = authorId('Author Two')
const three = authorId('Author Three')
const solo = itemId('Book Solo')
const ebook = itemId('Ebook Only')
const book1 = itemId('Book 1')
const books = db.query<{ id: string }, []>("SELECT id FROM libraries WHERE name = 'Books'").get()!.id
const userId = (name: string) => db.query<{ id: string }, [string]>('SELECT id FROM users WHERE username = ?').get(name)!.id
const podcasts = db.query<{ id: string }, []>("SELECT id FROM libraries WHERE name = 'Podcasts'").get()!.id
// `restricted` moved to the Podcasts library only, so Author One (Books) is in an inaccessible library: 404, not 403
const podcastsOnly = [{ method: 'PATCH' as const, path: `/api/users/${userId('restricted')}`, as: 'root' as const, body: { permissions: { accessAllLibraries: false }, librariesAccessible: [podcasts] } }]
// `user` gets `update` but not `upload`, so the 403 is `uploadImage`'s own check
const updateOnly = [{ method: 'PATCH' as const, path: `/api/users/${userId('user')}`, as: 'root' as const, body: { permissions: { update: true, upload: false } } }]
db.close()

const unknown = '00000000-0000-4000-8000-000000000000'
const actors: Actor[] = ['root', 'admin', 'user', 'restricted', 'guest', 'tagged', 'apikey', 'anon']
const author = (id: string, rest = '') => `/api/authors/${id}${rest}`
const meta = (id: string) => `<METADATA>/items/${id}/metadata.json`
const whitelist = { SSRF_REQUEST_FILTER_WHITELIST: '127.0.0.1' }
// `updatedAt` is the write time on each server (the row's and the response's).
const stamped = (row: number) => [`/authors/${row}/updatedAt`]

export const cases: ContractCase[] = [
  // GET /authors/:id (AuthorController.middleware: 404 for an unknown author or an inaccessible library)
  ...actors.map((as): ContractCase => ({ name: `authors: get Author One with items and series as ${as}`, method: 'GET', path: author(one, '?include=items,series'), as })),
  ...actors.map((as): ContractCase => ({ name: `authors: get Author Two with items and library as ${as}`, method: 'GET', path: author(two, `?include=items&library=${books}`), as })),
  { name: 'authors: get Author One without include as user', method: 'GET', path: author(one), as: 'user' },
  { name: 'authors: get Author One with series but not items as user', method: 'GET', path: author(one, '?include=series'), as: 'user' },
  { name: 'authors: get Author Three with items, series as user', method: 'GET', path: author(three, '?include=items,series'), as: 'user' },
  { name: 'authors: get unknown author (404) as user', method: 'GET', path: author(unknown), as: 'user' },
  { name: 'authors: get non-UUID author (404) as user', method: 'GET', path: author('nope'), as: 'user' },

  // PATCH /authors/:id (canUpdate)
  { name: 'authors: patch as guest (403)', method: 'PATCH', path: author(two), as: 'guest', body: { name: 'X' } },
  { name: 'authors: patch as user (403)', method: 'PATCH', path: author(two), as: 'user', body: { name: 'X' } },
  { name: 'authors: patch unknown author (404) as admin', method: 'PATCH', path: author(unknown), as: 'admin', body: { name: 'X' } },
  { name: 'authors: patch with no valid key (400) as admin', method: 'PATCH', path: author(two), as: 'admin', body: { name: 5, imagePath: '/etc/passwd' } },
  { name: 'authors: patch with an empty body (400) as admin', method: 'PATCH', path: author(two), as: 'admin', body: {} },
  { name: 'authors: patch the same name (not updated) as admin', method: 'PATCH', path: author(two), as: 'admin', body: { name: 'Author Two' }, mutates: true, dbTables: ['authors'] },
  {
    name: 'authors: rename Author Two as admin',
    method: 'PATCH',
    path: author(two),
    as: 'admin',
    body: { name: 'Jane Q. Renamed' },
    mutates: true,
    dbTables: ['authors', 'bookAuthors', 'libraryItems'],
    allow: [...stamped(0), '/author/updatedAt'],
    // metadata.json carries no timestamps of the author
    files: [meta(solo)]
  },
  {
    name: 'authors: patch description (sanitized), asin and null name as admin',
    method: 'PATCH',
    path: author(three),
    as: 'admin',
    body: { description: '<p onclick="x()">Hi <script>alert(1)</script><b>there</b></p>', asin: 'B000TEST', name: null },
    mutates: true,
    dbTables: ['authors', 'libraryItems'],
    allow: [...stamped(1), '/author/updatedAt'],
    // The null name is written into Ebook Only's metadata.json
    files: [meta(ebook)]
  },
  {
    name: 'authors: rename Author Three onto Author Two merges as admin',
    method: 'PATCH',
    path: author(three),
    as: 'admin',
    body: { name: 'Author Two' },
    mutates: true,
    dbTables: ['authors', 'bookAuthors', 'libraryItems'],
    // The new link's id is random and its createdAt the write time
    allow: ['/bookAuthors/2/id', '/bookAuthors/2/createdAt'],
    files: [meta(ebook)]
  },

  // DELETE /authors/:id (canDelete)
  { name: 'authors: delete as admin (403)', method: 'DELETE', path: author(three), as: 'admin' },
  { name: 'authors: delete as guest (403)', method: 'DELETE', path: author(three), as: 'guest' },
  { name: 'authors: delete Author Three as root', method: 'DELETE', path: author(three), as: 'root', mutates: true, dbTables: ['authors', 'bookAuthors', 'libraryItems'], files: [meta(ebook)] },
  {
    name: 'authors: delete Author One (with image) as root',
    method: 'DELETE',
    path: author(one),
    as: 'root',
    mutates: true,
    dbTables: ['authors', 'bookAuthors', 'libraryItems'],
    // The image file stays: legacy only purges the cache. Book 1 loses its author in metadata.json
    files: [`<METADATA>/authors/${one}.jpg`, meta(book1)]
  },

  // POST /authors/:id/image (canUpdate in the middleware, then canUpload, then the url)
  { name: 'authors: upload image as guest (403)', method: 'POST', path: author(two, '/image'), as: 'guest', body: { url: 'http://x/a.jpg' } },
  { name: 'authors: upload image as user (403)', method: 'POST', path: author(two, '/image'), as: 'user', body: { url: 'http://x/a.jpg' } },
  { name: 'authors: upload image for unknown author (404) as admin', method: 'POST', path: author(unknown, '/image'), as: 'admin', body: { url: 'http://x/a.jpg' } },
  { name: 'authors: upload image without url (400) as admin', method: 'POST', path: author(two, '/image'), as: 'admin', body: {} },
  { name: 'authors: upload image with ftp url (400) as admin', method: 'POST', path: author(two, '/image'), as: 'admin', body: { url: 'ftp://x' } },
  { name: 'authors: upload image with a number url (400) as admin', method: 'POST', path: author(two, '/image'), as: 'admin', body: { url: 5 } },
  { name: 'authors: upload image with an array url (400) as admin', method: 'POST', path: author(two, '/image'), as: 'admin', body: { url: ['http://x/a.jpg'] } },
  {
    name: 'authors: upload image from a url as admin',
    method: 'POST',
    path: author(two, '/image'),
    as: 'admin',
    body: { url: '{{stubOrigin}}/items/author.jpg' },
    env: whitelist,
    mutates: true,
    dbTables: ['authors'],
    allow: [...stamped(0), '/author/updatedAt'],
    files: [`<METADATA>/authors/${two}.jpg`]
  },
  {
    name: 'authors: upload a png url replaces the image as admin',
    method: 'POST',
    path: author(one, '/image'),
    as: 'admin',
    body: { url: '{{stubOrigin}}/items/author.png' },
    env: whitelist,
    mutates: true,
    dbTables: ['authors'],
    allow: [...stamped(2), '/author/updatedAt'],
    files: [`<METADATA>/authors/${one}.png`, `<METADATA>/authors/${one}.jpg`]
  },
  { name: 'authors: upload an svg url (400) as admin', method: 'POST', path: author(two, '/image'), as: 'admin', body: { url: '{{stubOrigin}}/items/cover.svg' }, env: whitelist, mutates: true, dbTables: ['authors'] },
  { name: 'authors: upload a url that answers 404 (400) as admin', method: 'POST', path: author(two, '/image'), as: 'admin', body: { url: '{{stubOrigin}}/items/missing.jpg' }, env: whitelist, mutates: true, dbTables: ['authors'] },
  { name: 'authors: upload from a loopback url without the whitelist (400, SSRF) as admin', method: 'POST', path: author(two, '/image'), as: 'admin', body: { url: 'http://127.0.0.1:1/x.jpg' }, mutates: true, dbTables: ['authors'] },

  // DELETE /authors/:id/image (canDelete in the middleware)
  { name: 'authors: remove image as admin (403)', method: 'DELETE', path: author(one, '/image'), as: 'admin' },
  { name: 'authors: remove image of an author without one (400) as root', method: 'DELETE', path: author(two, '/image'), as: 'root' },
  {
    name: 'authors: remove the image of Author One as root',
    method: 'DELETE',
    path: author(one, '/image'),
    as: 'root',
    mutates: true,
    dbTables: ['authors'],
    allow: [...stamped(2), '/author/updatedAt'],
    files: [`<METADATA>/authors/${one}.jpg`]
  },

  // Need A3's PATCH /users/:id in their setup
  { name: 'authors: get an author in an inaccessible library as restricted (404)', method: 'GET', path: author(one, '?include=items'), as: 'restricted', setup: podcastsOnly, mutates: true },
  { name: 'authors: upload image with update but without upload (403) as user', method: 'POST', path: author(one, '/image'), as: 'user', setup: updateOnly, mutates: true, body: { url: 'http://x/a.jpg' } }
]
