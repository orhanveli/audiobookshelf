import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../src/types'

// Book Solo has `cover.jpg` (a library file); Book 1 and the podcast have no cover. Author One has an image in <METADATA>/authors;
// Author Two has none. `storeCoverWithItem` is off, so a new cover goes to <METADATA>/items/<id>/. Cover and image GETs are public.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const itemId = (title: string) => db.query<{ id: string }, [string]>('SELECT id FROM libraryItems WHERE title = ?').get(title)!.id
const authorId = (name: string) => db.query<{ id: string }, [string]>('SELECT id FROM authors WHERE name = ?').get(name)!.id
const solo = itemId('Book Solo')
const book1 = itemId('Book 1')
const authorOne = authorId('Author One')
const authorTwo = authorId('Author Two')
db.close()

const unknown = '00000000-0000-4000-8000-000000000000'
const ZERO = '00000000-0000-0000-0000-000000000000'
const XACCEL = { USE_X_ACCEL: '/protected' }
// The media and metadata roots differ per server and follow the prefix with no separator, where the harness's path-boundary root
// rewrite does not apply; the prefix and the path below the root are still compared.
const xaccelMask = { 'x-accel-redirect': '(?<=^/protected)/.+?/(media|metadata)(?=/(books|cache)/)' }
const webp = { accept: 'image/webp' }
const jpeg = { accept: 'image/jpeg' }
const cover = (id: string, query = '') => `/api/items/${id}/cover${query}`
const image = (id: string, query = '') => `/api/authors/${id}/image${query}`
const capacitor = { origin: 'capacitor://localhost' }
const evil = { origin: 'https://evil.example' }
// The upload and download cases write a cover during the request; `stamped` rows carry the write time (cannot match).
const coverTables = ['libraryItems', 'books']
const coverAllow = ['/libraryItems/1/updatedAt', '/books/0/updatedAt', '/libraryItems/3/updatedAt', '/books/2/updatedAt']

// Each GET is sent with the same query to a cover and to an author image.
const reads: Array<[string, string, Record<string, string>?]> = [
  ['webp by default (Accept image/webp)', '', webp],
  ['jpeg when webp is not accepted', '', jpeg],
  ['*/* means webp', '', { accept: '*/*' }],
  ['width=100', '?width=100', jpeg],
  ['width=100&height=50', '?width=100&height=50', jpeg],
  ['width above 4096 is clamped', '?width=5000', jpeg],
  ['width=0 means the default', '?width=0', jpeg],
  ['width=abc means the default', '?width=abc', jpeg],
  ['format=png', '?format=png', jpeg],
  ['format=gif (400)', '?format=gif', jpeg],
  ['format twice (400)', '?format=png&format=jpeg', jpeg],
  ['raw=1', '?raw=1', jpeg],
  ['ts=123 adds Cache-Control', '?ts=123&format=jpeg', jpeg],
  // Express `send` keeps the Cache-Control the route set (the author image ignores `ts`)
  ['raw=1&ts=123 keeps Cache-Control', '?raw=1&ts=123', jpeg]
]

export const cases: ContractCase[] = [
  ...reads.flatMap(([what, query, headers]): ContractCase[] => [
    { name: `covers: GET Book Solo cover, ${what}, anon`, method: 'GET', path: cover(solo, query), as: 'anon', headers },
    { name: `authors: image of Author One, ${what}, anon`, method: 'GET', path: image(authorOne, query), as: 'anon', headers }
  ]),
  { name: 'covers: GET a cover as user', method: 'GET', path: cover(solo), as: 'user', headers: jpeg },
  // Public by design: no access check on the item or author, whatever the actor
  ...(['restricted', 'tagged'] as const).flatMap((as): ContractCase[] => [
    { name: `covers: GET a cover as ${as}`, method: 'GET', path: cover(solo), as, headers: jpeg },
    { name: `covers: GET the hidden Book 1 cover path as ${as} (404, no cover)`, method: 'GET', path: cover(book1), as, headers: jpeg },
    { name: `authors: image of Author One as ${as}`, method: 'GET', path: image(authorOne), as, headers: jpeg }
  ]),
  { name: 'covers: GET a cover with an invalid Bearer token, anon', method: 'GET', path: cover(solo), as: 'anon', headers: { ...jpeg, authorization: 'Bearer not-a-token' } },
  { name: 'authors: image with an invalid Bearer token, anon', method: 'GET', path: image(authorOne), as: 'anon', headers: { ...jpeg, authorization: 'Bearer not-a-token' } },
  { name: 'covers: GET non-UUID id (400), anon', method: 'GET', path: cover('not-a-uuid'), as: 'anon' },
  { name: 'covers: GET item without a cover (404), anon', method: 'GET', path: cover(book1), as: 'anon', headers: jpeg },
  { name: 'covers: GET raw of item without a cover (404), anon', method: 'GET', path: cover(book1, '?raw=1'), as: 'anon' },
  { name: 'covers: GET unknown item (404), anon', method: 'GET', path: cover(unknown), as: 'anon', headers: jpeg },
  { name: 'authors: image of an author without one (404), anon', method: 'GET', path: image(authorTwo), as: 'anon', headers: jpeg },
  { name: 'authors: image raw of an author without one (404), anon', method: 'GET', path: image(authorTwo, '?raw=1'), as: 'anon' },
  { name: 'authors: image of an unknown author raw (404), anon', method: 'GET', path: image(unknown, '?raw=1'), as: 'anon' },
  { name: 'authors: image non-UUID id (400), anon', method: 'GET', path: image('nope'), as: 'anon' },
  // The second request is served from the cache file the first one wrote: same bytes
  { name: 'covers: GET writes the cache, anon', method: 'GET', path: cover(solo, '?width=120'), as: 'anon', headers: jpeg, mutates: true, pairGroup: 'covers-cache', files: [`<METADATA>/cache/covers/${solo}_120.jpeg`] },
  { name: 'covers: GET from the cache, anon', method: 'GET', path: cover(solo, '?width=120'), as: 'anon', headers: jpeg, mutates: true, pairGroup: 'covers-cache' },
  { name: 'authors: image writes the cache, anon', method: 'GET', path: image(authorOne, '?width=120'), as: 'anon', headers: jpeg, mutates: true, pairGroup: 'covers-cache', files: [`<METADATA>/cache/images/${authorOne}_120.jpeg`] },
  { name: 'authors: image from the cache, anon', method: 'GET', path: image(authorOne, '?width=120'), as: 'anon', headers: jpeg, mutates: true, pairGroup: 'covers-cache' },
  // USE_X_ACCEL: 204 + X-Accel-Redirect for the cover (cached or fresh, and raw); the author image always streams
  { name: 'covers: GET with X-Accel, anon', method: 'GET', path: cover(solo), as: 'anon', headers: jpeg, env: XACCEL, pairGroup: 'covers-xaccel', headerMasks: xaccelMask },
  { name: 'covers: GET with X-Accel from the cache, anon', method: 'GET', path: cover(solo), as: 'anon', headers: jpeg, env: XACCEL, pairGroup: 'covers-xaccel', headerMasks: xaccelMask },
  { name: 'covers: GET raw with X-Accel, anon', method: 'GET', path: cover(solo, '?raw=1'), as: 'anon', env: XACCEL, pairGroup: 'covers-xaccel', headerMasks: xaccelMask },
  { name: 'covers: GET raw with ts and X-Accel keeps Cache-Control, anon', method: 'GET', path: cover(solo, '?raw=1&ts=123'), as: 'anon', env: XACCEL, pairGroup: 'covers-xaccel', headerMasks: xaccelMask },
  { name: 'authors: image with X-Accel, anon', method: 'GET', path: image(authorOne), as: 'anon', headers: jpeg, env: XACCEL, pairGroup: 'covers-xaccel' },

  // POST /items/:id/cover: multipart upload or a url (canUpdate in the middleware, then canUpload)
  { name: 'covers: upload as guest (403)', method: 'POST', path: cover(book1), as: 'guest', multipart: { files: [{ field: 'cover', filename: 'c.jpg', content: 'x' }] } },
  { name: 'covers: upload as anon (401)', method: 'POST', path: cover(book1), as: 'anon', multipart: { files: [{ field: 'cover', filename: 'c.jpg', content: 'x' }] } },
  { name: 'covers: upload without a file or url as admin (400)', method: 'POST', path: cover(book1), as: 'admin', body: {} },
  { name: 'covers: upload a .gif as admin (400)', method: 'POST', path: cover(book1), as: 'admin', multipart: { files: [{ field: 'cover', filename: 'c.gif', content: 'x' }] } },
  {
    name: 'covers: upload a cover file as admin',
    method: 'POST',
    path: cover(book1),
    as: 'admin',
    multipart: { files: [{ field: 'cover', filename: 'New.JPG', content: 'not checked' }] },
    mutates: true,
    dbTables: coverTables,
    allow: coverAllow,
    files: [`<METADATA>/items/${book1}/cover.jpg`]
  },
  {
    name: 'covers: download a cover from a url as admin',
    method: 'POST',
    path: cover(book1),
    as: 'admin',
    body: { url: '{{stubOrigin}}/items/cover.jpg' },
    env: { SSRF_REQUEST_FILTER_WHITELIST: '127.0.0.1' },
    mutates: true,
    dbTables: coverTables,
    allow: coverAllow,
    files: [`<METADATA>/items/${book1}/cover.jpg`, `<METADATA>/items/${book1}/cover`]
  },
  {
    name: 'covers: download a url that is not an image as admin (400)',
    method: 'POST',
    path: cover(book1),
    as: 'admin',
    body: { url: '{{stubOrigin}}/items/not-an-image.jpg' },
    env: { SSRF_REQUEST_FILTER_WHITELIST: '127.0.0.1' },
    mutates: true,
    files: [`<METADATA>/items/${book1}/cover`]
  },
  { name: 'covers: download an svg url as admin (400)', method: 'POST', path: cover(book1), as: 'admin', body: { url: '{{stubOrigin}}/items/cover.svg' }, env: { SSRF_REQUEST_FILTER_WHITELIST: '127.0.0.1' }, mutates: true },
  { name: 'covers: download from a loopback url without the whitelist as admin (400, SSRF)', method: 'POST', path: cover(book1), as: 'admin', body: { url: 'http://127.0.0.1:1/x.jpg' }, mutates: true },
  {
    name: 'covers: PATCH media with a cover url as admin',
    method: 'PATCH',
    path: `/api/items/${book1}/media`,
    as: 'admin',
    body: { url: '{{stubOrigin}}/items/cover.jpg' },
    env: { SSRF_REQUEST_FILTER_WHITELIST: '127.0.0.1' },
    mutates: true,
    dbTables: coverTables,
    allow: [...coverAllow, '/libraryItem/updatedAt'],
    files: [`<METADATA>/items/${book1}/cover.jpg`]
  },

  // PATCH /items/:id/cover: the cover must be one of the item's library files
  { name: 'covers: set cover without a path as admin (400)', method: 'PATCH', path: cover(solo), as: 'admin', body: {} },
  { name: 'covers: set cover to an http url as admin (500)', method: 'PATCH', path: cover(solo), as: 'admin', body: { cover: 'http://x/c.jpg' } },
  { name: 'covers: set cover outside the item as admin (500)', method: 'PATCH', path: cover(solo), as: 'admin', body: { cover: '{{media}}/books/Author One/Series A/Book 1/01.mp3' } },
  { name: 'covers: set cover to a path that escapes the item as admin (500)', method: 'PATCH', path: cover(solo), as: 'admin', body: { cover: '{{media}}/books/Author Two/Book Solo/../../../../etc/passwd' } },
  { name: 'covers: set cover to the current one as admin', method: 'PATCH', path: cover(solo), as: 'admin', body: { cover: '{{media}}/books/Author Two/Book Solo/cover.jpg' } },
  { name: 'covers: set cover to a non-image library file as admin (500)', method: 'PATCH', path: `/api/items/${book1}/cover`, as: 'admin', body: { cover: '{{media}}/books/Author One/Series A/Book 1/01.mp3' }, mutates: true, dbTables: coverTables },
  { name: 'covers: set cover as guest (403)', method: 'PATCH', path: cover(solo), as: 'guest', body: { cover: 'x' } },
  // DELETE /items/:id/cover (canDelete in the middleware: only root has it)
  { name: 'covers: remove the Book Solo cover as admin (403)', method: 'DELETE', path: cover(solo), as: 'admin' },
  { name: 'covers: remove a cover as guest (403)', method: 'DELETE', path: cover(solo), as: 'guest' },
  // Remove, then set the library file again: not the current cover any more, so `validateCoverPath` copies it into <METADATA>/items/<id>
  {
    name: 'covers: remove the Book Solo cover as root',
    method: 'DELETE',
    path: cover(solo),
    as: 'root',
    mutates: true,
    pairGroup: 'covers-remove',
    dbTables: coverTables,
    allow: coverAllow,
    // The library file stays: only `coverPath` is cleared
    files: ['<MEDIA>/books/Author Two/Book Solo/cover.jpg']
  },
  {
    name: 'covers: set the removed cover again copies it as admin',
    method: 'PATCH',
    path: cover(solo),
    as: 'admin',
    body: { cover: '{{media}}/books/Author Two/Book Solo/cover.jpg' },
    mutates: true,
    pairGroup: 'covers-remove',
    dbTables: coverTables,
    allow: coverAllow,
    files: [`<METADATA>/items/${solo}/cover.jpg`]
  },
  { name: 'covers: remove a cover that is not set as root', method: 'DELETE', path: cover(book1), as: 'root', mutates: true, pairGroup: 'covers-remove', dbTables: coverTables, allow: coverAllow },

  // From pending/cors-cover.ts: legacy adds Access-Control-* only for an allowed origin on cover/ebook paths.
  { name: 'cors: OPTIONS cover, other origin', method: 'OPTIONS', path: cover(ZERO), as: 'anon', headers: evil },
  { name: 'cors: OPTIONS cover, no origin', method: 'OPTIONS', path: cover(ZERO), as: 'anon' },
  { name: 'cors: GET cover, allowed origin', method: 'GET', path: cover(ZERO), as: 'anon', headers: capacitor },
  { name: 'cors: GET cover, other origin', method: 'GET', path: cover(ZERO), as: 'anon', headers: evil },
  // From pending/cover-trailing-slash.ts (R30): legacy tests its public patterns against `req.path`, which keeps the slash.
  { name: 'covers: GET with trailing slash needs auth, anon', method: 'GET', path: `/api/items/${ZERO}/cover/`, as: 'anon' },
  { name: 'covers: GET without trailing slash is public, anon', method: 'GET', path: `/api/items/${ZERO}/cover`, as: 'anon' },
  { name: 'authors: image GET with trailing slash needs auth, anon', method: 'GET', path: `/api/authors/${ZERO}/image/`, as: 'anon' }
]
