import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { Actor, ContractCase } from '../src/types'

const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const idOf = (mediaType: string) => db.query<{ id: string }, [string]>('SELECT id FROM libraries WHERE mediaType = ?').get(mediaType)!.id
const books = idOf('book')
const podcasts = idOf('podcast')
const folderOf = (libraryId: string) => db.query<{ id: string }, [string]>('SELECT id FROM libraryFolders WHERE libraryId = ?').get(libraryId)!.id
const bookFolder = folderOf(books)
const itemId = (title: string) => db.query<{ id: string }, [string]>('SELECT li.id FROM libraryItems li JOIN books b ON b.id = li.mediaId WHERE b.title = ?').get(title)!.id
const [book1, solo, ebook] = [itemId('Book 1'), itemId('Book Solo'), itemId('Ebook Only')]
const podcastItem = db.query<{ id: string }, []>("SELECT id FROM libraryItems WHERE mediaType = 'podcast'").get()!.id
db.close()

const unknown = '00000000-0000-4000-8000-000000000000'
const actors: Actor[] = ['root', 'admin', 'user', 'restricted', 'guest', 'tagged', 'apikey', 'anon']
// `apikey` is an admin's key: it passes every admin check, so it is not among the actors a write is denied to.
const denied: Actor[] = ['user', 'restricted', 'guest', 'tagged', 'anon']
const b64 = (v: string) => encodeURIComponent(Buffer.from(v).toString('base64'))
// Both servers create the same absolute directories (their media roots differ, /tmp does not).
const tmp = (name: string) => `/tmp/abs-contract-libraries-writes/${name}`
const req = (name: string, method: ContractCase['method'], p: string, as: Actor, extra: Partial<ContractCase> = {}): ContractCase => ({ name: `libraries: ${name}`, method, path: p, as, ...extra })
const post = (name: string, p: string, as: Actor, body?: unknown, extra: Partial<ContractCase> = {}) => req(name, 'POST', p, as, { body, ...extra })
const patch = (name: string, p: string, as: Actor, body?: unknown, extra: Partial<ContractCase> = {}) => req(name, 'PATCH', p, as, { body, ...extra })

// The row and the response carry the time of the write: every library write answers `lastUpdate`, the row `updatedAt`.
const stamps = ['/lastUpdate', '/libraries/0/updatedAt', '/libraries/1/updatedAt'] // JSON pointers of the response and of the `libraries` row
const books3 = ['/books/0/updatedAt', '/books/1/updatedAt', '/books/2/updatedAt'] // the narrator rewrite touches `updatedAt`
const created = ['/id', '/createdAt', '/lastUpdate', '/folders/0/id', '/folders/0/addedAt', '/folders/0/libraryId'] // a new library: random ids and the time of the write
const rows = (table: string, from: number, count: number, columns: string[]) => Array.from({ length: count }, (_, i) => columns.map((c) => `/${table}/${from + i}/${c}`)).flat()
// Rows a create adds: libraries from index 2 (the fixture has two), their folders from index 2 (one per fixture library), all with random ids and the time of the write.
const createdDb = [...rows('libraries', 2, 2, ['id', 'createdAt', 'updatedAt']), ...rows('libraryFolders', 2, 3, ['id', 'createdAt', 'updatedAt', 'libraryId'])]

export const cases: ContractCase[] = [
  // --- OPTIONS and the cache route (moved from pending/libraries.ts) ---
  req('OPTIONS list as user', 'OPTIONS', '/api/libraries', 'user'),
  req('OPTIONS one as user', 'OPTIONS', `/api/libraries/${books}`, 'user'),
  req('OPTIONS unknown sub-path as user', 'OPTIONS', `/api/libraries/${books}/nope`, 'user'),
  // qs parses `limit[]=-1` to an array; Number(['-1']) is -1: 400.
  req('get, limit[] array form', 'GET', `/api/libraries/${books}?limit[]=-1`, 'user'),

  // --- create ---
  ...denied.map((as) => post(`create as ${as}`, '/api/libraries', as, { name: 'X', folders: [{ fullPath: tmp('denied') }] })),
  post('create without a name', '/api/libraries', 'admin', { folders: [{ fullPath: tmp('x') }] }),
  post('create, name not a string', '/api/libraries', 'admin', { name: 5, folders: [{ fullPath: tmp('x') }] }),
  post('create, folders not an array', '/api/libraries', 'admin', { name: 'X', folders: 'nope' }),
  post('create, folder without a path', '/api/libraries', 'admin', { name: 'X', folders: [{}] }),
  post('create, empty folders is accepted by the check', '/api/libraries', 'admin', { name: 'X', folders: [], settings: [] }),
  post('create, mediaType not a string', '/api/libraries', 'admin', { name: 'X', folders: [{ path: tmp('x') }], mediaType: 5 }),
  post('create, settings an array', '/api/libraries', 'admin', { name: 'X', folders: [{ path: tmp('x') }], settings: [1] }),
  post('create, metadataPrecedence not an array', '/api/libraries', 'admin', { name: 'X', folders: [{ path: tmp('x') }], settings: { metadataPrecedence: 'a' } }),
  post('create, autoScanCronExpression not a string', '/api/libraries', 'admin', { name: 'X', folders: [{ path: tmp('x') }], settings: { autoScanCronExpression: 5 } }),
  post('create, markAsFinishedPercentComplete not a number', '/api/libraries', 'admin', { name: 'X', folders: [{ path: tmp('x') }], settings: { markAsFinishedPercentComplete: 'abc' } }),
  post('create, markAsFinishedPercentComplete over 100', '/api/libraries', 'admin', { name: 'X', folders: [{ path: tmp('x') }], settings: { markAsFinishedPercentComplete: 101 } }),
  post('create, markAsFinishedTimeRemaining negative', '/api/libraries', 'admin', { name: 'X', folders: [{ path: tmp('x') }], settings: { markAsFinishedTimeRemaining: -1 } }),
  post('create, setting of the wrong type', '/api/libraries', 'admin', { name: 'X', folders: [{ path: tmp('x') }], settings: { disableWatcher: 'yes' } }),
  post('create, unknown custom provider', '/api/libraries', 'admin', { name: 'X', folders: [{ path: tmp('x') }], provider: 'custom-nope' }),
  post('create, folder that cannot be created', '/api/libraries', 'admin', { name: 'X', folders: [{ path: '/dev/null/x' }] }),
  // a pair of its own, in file order: the display order of each new library follows the last
  post('create book library', '/api/libraries', 'admin', { name: 'New Books', folders: [{ fullPath: tmp('books') }], settings: { audiobooksOnly: true, markAsFinishedPercentComplete: '50', metadataPrecedence: ['folderStructure'] } }, { mutates: true, pairGroup: 'libraries-create', allow: [...created, ...createdDb], dbTables: ['libraries', 'libraryFolders'] }),
  post('create podcast library as root', '/api/libraries', 'root', { name: 'New Podcasts', mediaType: 'podcast', icon: 'podcast', provider: 'itunes', folders: [{ path: tmp('podcasts') }, { path: tmp('podcasts2') }], settings: { podcastSearchRegion: 'de', unknownSetting: 1 } }, {
    mutates: true, pairGroup: 'libraries-create', dbTables: ['libraries', 'libraryFolders'],
    allow: [...created, ...createdDb, '/folders/1/id', '/folders/1/addedAt', '/folders/1/libraryId']
  }),

  // --- update ---
  ...denied.map((as) => patch(`update as ${as}`, `/api/libraries/${books}`, as, { name: 'Renamed' })),
  patch('update, name not a string', `/api/libraries/${books}`, 'admin', { name: 5 }),
  patch('update, displayOrder not a number', `/api/libraries/${books}`, 'admin', { displayOrder: 'abc' }),
  patch('update, unknown custom provider', `/api/libraries/${books}`, 'admin', { provider: 'custom-nope' }),
  patch('update, metadataPrecedence not an array', `/api/libraries/${books}`, 'admin', { settings: { metadataPrecedence: 'a' } }),
  patch('update, autoScanCronExpression not a string', `/api/libraries/${books}`, 'admin', { settings: { autoScanCronExpression: 5 } }),
  patch('update, markAsFinishedPercentComplete not a number', `/api/libraries/${books}`, 'admin', { settings: { markAsFinishedPercentComplete: 'abc' } }),
  patch('update, markAsFinishedPercentComplete over 100', `/api/libraries/${books}`, 'admin', { settings: { markAsFinishedPercentComplete: 101 } }),
  patch('update, markAsFinishedTimeRemaining not a number', `/api/libraries/${books}`, 'admin', { settings: { markAsFinishedTimeRemaining: 'abc' } }),
  patch('update, markAsFinishedTimeRemaining negative', `/api/libraries/${books}`, 'admin', { settings: { markAsFinishedTimeRemaining: -1 } }),
  patch('update, setting of the wrong type', `/api/libraries/${books}`, 'admin', { settings: { disableWatcher: 'yes' } }),
  patch('update, new folder that cannot be created', `/api/libraries/${books}`, 'admin', { folders: [{ id: bookFolder }, { path: '/dev/null/x' }] }),
  patch('update unknown library', `/api/libraries/${unknown}`, 'admin', { name: 'x' }),
  // one pair, each case on top of the last
  patch('update nothing changes', `/api/libraries/${books}`, 'admin', { name: 'Books', settings: { disableWatcher: false } }, { mutates: true, pairGroup: 'libraries-update', dbTables: ['libraries', 'libraryFolders'] }),
  patch('update name, icon, displayOrder', `/api/libraries/${books}`, 'admin', { name: 'Renamed', icon: 'audiobookshelf', displayOrder: 5 }, { mutates: true, pairGroup: 'libraries-update', allow: stamps, dbTables: ['libraries'] }),
  patch('update displayOrder as a string', `/api/libraries/${books}`, 'admin', { displayOrder: '3' }, { mutates: true, pairGroup: 'libraries-update', allow: stamps, dbTables: ['libraries'] }),
  patch('update settings', `/api/libraries/${books}`, 'root', { settings: { audiobooksOnly: true, hideSingleBookSeries: true, markAsFinishedPercentComplete: '60', markAsFinishedTimeRemaining: null, metadataPrecedence: ['folderStructure', 'audioMetatags'], autoScanCronExpression: '0 0 * * *', unknownSetting: 1 } }, { mutates: true, pairGroup: 'libraries-update', allow: stamps, dbTables: ['libraries'] }),
  patch('update disableWatcher', `/api/libraries/${books}`, 'admin', { settings: { disableWatcher: true } }, { mutates: true, pairGroup: 'libraries-update', allow: stamps, dbTables: ['libraries'] }),
  patch('update add a folder', `/api/libraries/${books}`, 'admin', { folders: [{ id: bookFolder }, { fullPath: tmp('added') }] }, {
    mutates: true, pairGroup: 'libraries-update', dbTables: ['libraries', 'libraryFolders'],
    allow: [...stamps, '/folders/1/id', '/folders/1/addedAt', '/folders/1/libraryId', ...rows('libraryFolders', 2, 1, ['id', 'createdAt', 'updatedAt'])]
  }),
  patch('update podcast library settings', `/api/libraries/${podcasts}`, 'admin', { settings: { podcastSearchRegion: 'de', autoScanCronExpression: null } }, { mutates: true, pairGroup: 'libraries-update', allow: stamps, dbTables: ['libraries'] }),

  // --- reorder ---
  ...denied.map((as) => post(`order as ${as}`, '/api/libraries/order', as, [{ id: books, newOrder: 2 }])),
  post('order, body not an array', '/api/libraries/order', 'admin', { id: books, newOrder: 2 }),
  post('order, newOrder a string', '/api/libraries/order', 'admin', [{ id: books, newOrder: '2' }]),
  post('order, unknown library', '/api/libraries/order', 'admin', [{ id: unknown, newOrder: 2 }]),
  post('order, nothing changes', '/api/libraries/order', 'admin', [{ id: books, newOrder: 1 }], { mutates: true, dbTables: ['libraries'] }),
  post('order, swap', '/api/libraries/order', 'admin', [{ id: books, newOrder: 2 }, { id: podcasts, newOrder: 1 }], { mutates: true, allow: ['/libraries/0/lastUpdate', '/libraries/1/lastUpdate', '/libraries/0/updatedAt', '/libraries/1/updatedAt'], dbTables: ['libraries'] }),

  // --- delete: the denied actors and an unknown library never reach the item cleanup (A2); the success paths are in pending/libraries-needs-items.ts ---
  // `mutates` + `dbTables` so a deny that turned into an allow shows as a diff instead of corrupting the shared server pair; one `pairGroup` shares a single pair (nothing here writes when the deny holds)
  ...denied.map((as) => req(`delete as ${as}`, 'DELETE', `/api/libraries/${books}`, as, { mutates: true, pairGroup: 'libraries-delete-denied', dbTables: ['libraries', 'libraryItems'] })),
  req('delete unknown library', 'DELETE', `/api/libraries/${unknown}`, 'admin', { mutates: true, pairGroup: 'libraries-delete-denied', dbTables: ['libraries', 'libraryItems'] }),

  // --- issues (the fixture has none: nothing is removed) ---
  ...actors.map((as) => req(`remove issues as ${as}`, 'DELETE', `/api/libraries/${books}/issues`, as)),
  req('remove issues, unknown library', 'DELETE', `/api/libraries/${unknown}/issues`, 'admin'),

  // --- narrators ---
  ...denied.map((as) => req(`rename narrator as ${as}`, 'PATCH', `/api/libraries/${books}/narrators/${b64('Narrator One')}`, as, { body: { name: 'Narrator Uno' } })),
  ...denied.map((as) => req(`remove narrator as ${as}`, 'DELETE', `/api/libraries/${books}/narrators/${b64('Narrator Two')}`, as)),
  patch('rename narrator without a name', `/api/libraries/${books}/narrators/${b64('Narrator One')}`, 'admin', {}),
  patch('rename narrator, nobody has it', `/api/libraries/${books}/narrators/${b64('Nobody')}`, 'admin', { name: 'x' }),
  req('remove narrator, nobody has it', 'DELETE', `/api/libraries/${books}/narrators/${b64('Nobody')}`, 'admin'),
  // one pair, each case on top of the last (the first rename moves the narrator, so the same rename by the next actor finds nobody)
  ...(['root', 'apikey'] as Actor[]).map((as) => patch(`rename narrator as ${as}`, `/api/libraries/${books}/narrators/${b64('Narrator One')}`, as, { name: 'Narrator Uno' }, { mutates: true, pairGroup: 'libraries-narrators', dbTables: ['books'], allow: books3 })),
  patch('rename narrator to a name the book has', `/api/libraries/${books}/narrators/${b64('Narrator Two')}`, 'admin', { name: 'Narrator Uno' }, { mutates: true, pairGroup: 'libraries-narrators', dbTables: ['books'], allow: books3 }),
  req('remove narrator as admin', 'DELETE', `/api/libraries/${books}/narrators/${b64('Narrator Uno')}`, 'admin', { mutates: true, pairGroup: 'libraries-narrators', dbTables: ['books'], allow: books3 }),

  // --- unknown library: the middleware's 404 on every :id route ---
  req('rename narrator, unknown library', 'PATCH', `/api/libraries/${unknown}/narrators/${b64('Narrator One')}`, 'admin', { body: { name: 'x' } }),
  req('remove narrator, unknown library', 'DELETE', `/api/libraries/${unknown}/narrators/${b64('Narrator One')}`, 'admin'),
  post('remove-metadata, unknown library', `/api/libraries/${unknown}/remove-metadata`, 'admin'),
  req('podcast-titles, unknown library', 'GET', `/api/libraries/${unknown}/podcast-titles`, 'admin'),
  req('download, unknown library', 'GET', `/api/libraries/${unknown}/download?ids=${book1}`, 'user'),
  req('episode-downloads, unknown library', 'GET', `/api/libraries/${unknown}/episode-downloads`, 'user'),

  // --- scan ---
  ...denied.map((as) => post(`scan as ${as}`, `/api/libraries/${books}/scan`, as)),
  post('scan unknown library', `/api/libraries/${unknown}/scan`, 'admin'),

  // --- metadata files ---
  // the fixture items carry no metadata file: `found` is 0 (the removal path is the unit test)
  ...actors.map((as) => post(`remove-metadata as ${as}`, `/api/libraries/${books}/remove-metadata`, as)),
  post('remove-metadata ext=abs', `/api/libraries/${books}/remove-metadata?ext=abs`, 'admin'),

  // --- podcast titles, episode downloads ---
  ...actors.map((as) => req(`podcast-titles podcast library as ${as}`, 'GET', `/api/libraries/${podcasts}/podcast-titles`, as)),
  req('podcast-titles book library', 'GET', `/api/libraries/${books}/podcast-titles`, 'admin'),
  ...actors.map((as) => req(`episode-downloads as ${as}`, 'GET', `/api/libraries/${podcasts}/episode-downloads`, as)),
  req('episode-downloads book library', 'GET', `/api/libraries/${books}/episode-downloads`, 'user'),

  // --- multi-item zip ---
  // One item per request: legacy's archiver walks several entries concurrently, so a two-item zip lists them in a different order from run to run.
  ...actors.map((as) => req(`download an item as ${as}`, 'GET', `/api/libraries/${books}/download?ids=${book1}`, as, { headerMasks: { 'content-disposition': 'LibraryItems-\\d+' } /* the file name carries Date.now() */ })),
  req('download without ids', 'GET', `/api/libraries/${books}/download`, 'user'),
  req('download, ids an array', 'GET', `/api/libraries/${books}/download?ids[]=${book1}`, 'user'),
  req('download unknown ids', 'GET', `/api/libraries/${books}/download?ids=${unknown}`, 'user'),
  req('download, one unknown id next to a real one', 'GET', `/api/libraries/${books}/download?ids=${unknown},${book1}`, 'user', { headerMasks: { 'content-disposition': 'LibraryItems-\\d+' } }),
  // the library scope of the query: the podcast item is in another library, so nothing is found
  req('download an item of another library', 'GET', `/api/libraries/${books}/download?ids=${podcastItem}`, 'user'),
  req('download an explicit book as restricted', 'GET', `/api/libraries/${books}/download?ids=${solo}`, 'restricted'),
  req('download a hidden book as tagged', 'GET', `/api/libraries/${books}/download?ids=${book1},${ebook}`, 'tagged')
]
