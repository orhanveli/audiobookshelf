import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { Actor, ContractCase, ContractRequest } from '../src/types'

// Ids come from the committed fixture so a rebuilt fixture keeps the cases valid.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const one = (query: string, ...params: string[]) => db.query<{ id: string }, string[]>(query).get(...params)!.id
const booksLibrary = one('SELECT id FROM libraries WHERE mediaType = ?', 'book')
const podcastsLibrary = one('SELECT id FROM libraries WHERE mediaType = ?', 'podcast')
const userPlaylist = one('SELECT id FROM playlists WHERE name = ?', 'Fixture Playlist') // `user`'s: Book 1, Book Solo
const adminPlaylist = one('SELECT id FROM playlists WHERE name = ?', 'Podcast Playlist') // `admin`'s: Episode One
const itemTitled = (title: string) => one('SELECT li.id FROM libraryItems li JOIN books b ON b.id = li.mediaId WHERE b.title = ?', title)
const book1 = itemTitled('Book 1')
const solo = itemTitled('Book Solo')
const ebook = itemTitled('Ebook Only')
const podcast = one("SELECT id FROM libraryItems WHERE mediaType = 'podcast'")
const episode1 = one('SELECT id FROM podcastEpisodes WHERE title = ?', 'Episode One')
const episode2 = one('SELECT id FROM podcastEpisodes WHERE title = ?', 'Episode Two')
const fixtureCollection = one('SELECT id FROM collections WHERE name = ?', 'Fixture Collection')
const emptyCollection = one('SELECT id FROM collections WHERE name = ?', 'Empty Collection')
db.close()

const unknown = '00000000-0000-4000-8000-000000000000'
const actors: Actor[] = ['root', 'admin', 'user', 'restricted', 'guest', 'tagged', 'apikey', 'anon']

const read = (name: string, urlPath: string, as: Actor): ContractCase => ({ name: `playlists: ${name}`, method: 'GET', path: urlPath, as })

// Writes share one server pair and run in order (pairGroup), each comparing both tables afterwards.
const dbTables = ['playlists', 'playlistMediaItems']
// Time of a write on each server: once a row is written it differs in every later case. Playlists created by a case have a
// random id; their entries and new entries have a random id and the insert time (row positions shift as rows come and go).
const stamps = [
  '/lastUpdate',
  ...Array.from({ length: 8 }, (_, i) => [`/playlists/${i}/id`, `/playlists/${i}/createdAt`, `/playlists/${i}/updatedAt`]).flat(),
  ...Array.from({ length: 16 }, (_, i) => [`/playlistMediaItems/${i}/id`, `/playlistMediaItems/${i}/createdAt`, `/playlistMediaItems/${i}/playlistId`]).flat()
]
// The response of a create: the new playlist's id and times.
const created = ['/id', '/lastUpdate', '/createdAt']
const write = (name: string, method: ContractRequest['method'], urlPath: string, as: Actor, body?: unknown, allow: string[] = []): ContractCase => ({
  name: `playlists: ${name}`,
  method,
  path: urlPath,
  as,
  ...(body === undefined ? {} : { body }),
  mutates: true,
  pairGroup: 'playlists',
  dbTables,
  allow: [...stamps, ...allow]
})
const item = (libraryItemId: string, episodeId?: string) => (episodeId ? { libraryItemId, episodeId } : { libraryItemId })

export const cases: ContractCase[] = [
  // GET /playlists: the user's own playlists only.
  ...actors.map((as) => read(`list as ${as}`, '/api/playlists', as)),
  // GET /playlists/:id: anyone but the owner is a 403 (before the library check).
  ...actors.map((as) => read(`get user's playlist as ${as}`, `/api/playlists/${userPlaylist}`, as)),
  read("get admin's podcast playlist as admin", `/api/playlists/${adminPlaylist}`, 'admin'),
  read("get admin's podcast playlist as restricted (403)", `/api/playlists/${adminPlaylist}`, 'restricted'),
  read('get unknown (404)', `/api/playlists/${unknown}`, 'user'),

  // GET /libraries/:id/playlists
  ...actors.map((as) => read(`library list as ${as}`, `/api/libraries/${booksLibrary}/playlists`, as)),
  read('library list, limit=1 page=0', `/api/libraries/${booksLibrary}/playlists?limit=1&page=0`, 'user'),
  read('library list, limit=1 page=1', `/api/libraries/${booksLibrary}/playlists?limit=1&page=1`, 'user'),
  read('library list, limit=abc', `/api/libraries/${booksLibrary}/playlists?limit=abc`, 'user'),
  read('library list, podcast library as admin', `/api/libraries/${podcastsLibrary}/playlists`, 'admin'),
  read('library list, podcast library as restricted (403)', `/api/libraries/${podcastsLibrary}/playlists`, 'restricted'),
  read('library list, unknown library (404)', `/api/libraries/${unknown}/playlists`, 'user'),

  // PATCH /playlists/:id
  write('update as another user (403)', 'PATCH', `/api/playlists/${userPlaylist}`, 'admin', { name: 'Nope' }),
  write('update unknown (404)', 'PATCH', `/api/playlists/${unknown}`, 'user', { name: 'Nope' }),
  write('update libraryId (400)', 'PATCH', `/api/playlists/${userPlaylist}`, 'user', { libraryId: podcastsLibrary }),
  write('update userId (400)', 'PATCH', `/api/playlists/${userPlaylist}`, 'user', { userId: unknown }),
  write('update non-string name (400)', 'PATCH', `/api/playlists/${userPlaylist}`, 'user', { name: 5 }),
  write('update non-string description (400)', 'PATCH', `/api/playlists/${userPlaylist}`, 'user', { description: 5 }),
  write('update items not an array (400)', 'PATCH', `/api/playlists/${userPlaylist}`, 'user', { items: 'x' }),
  write('update item without libraryItemId (400)', 'PATCH', `/api/playlists/${userPlaylist}`, 'user', { items: [{ episodeId: 'x' }] }),
  write('update item with a non-string episodeId (400)', 'PATCH', `/api/playlists/${userPlaylist}`, 'user', { items: [{ libraryItemId: book1, episodeId: 5 }] }),
  write('update with nothing to change', 'PATCH', `/api/playlists/${userPlaylist}`, 'user', { name: 'Fixture Playlist', description: '' }),
  write('update name (tags stripped) and description', 'PATCH', `/api/playlists/${userPlaylist}`, 'user', { name: '<b>Renamed</b> &amp; more', description: 'New description' }),
  write('update with the same name', 'PATCH', `/api/playlists/${userPlaylist}`, 'user', { name: 'Renamed & more' }),
  write('update reorders items', 'PATCH', `/api/playlists/${userPlaylist}`, 'user', { items: [item(solo), item(book1)] }),
  write('update reorder with the same order', 'PATCH', `/api/playlists/${userPlaylist}`, 'user', { items: [item(solo), item(book1)] }),
  write('update reorder, length mismatch (400)', 'PATCH', `/api/playlists/${userPlaylist}`, 'user', { items: [item(book1)] }),
  write('update reorder, unknown item (400)', 'PATCH', `/api/playlists/${userPlaylist}`, 'user', { items: [item(unknown), item(book1)] }),
  write('update name, then a failing reorder (name kept)', 'PATCH', `/api/playlists/${userPlaylist}`, 'user', { name: 'Kept', items: [item(book1)] }),

  // POST /playlists/:id/item
  write('add item without libraryItemId (400)', 'POST', `/api/playlists/${userPlaylist}/item`, 'user', {}),
  write('add unknown item (400)', 'POST', `/api/playlists/${userPlaylist}/item`, 'user', item(unknown)),
  write('add item with a number libraryItemId (400)', 'POST', `/api/playlists/${userPlaylist}/item`, 'user', { libraryItemId: 5 }),
  write('add item from another library (400)', 'POST', `/api/playlists/${userPlaylist}/item`, 'user', item(podcast, episode2)),
  write('add book with an episodeId (400)', 'POST', `/api/playlists/${userPlaylist}/item`, 'user', item(book1, episode2)),
  write('add item already in the playlist (400)', 'POST', `/api/playlists/${userPlaylist}/item`, 'user', item(book1)),
  write('add item to another user\'s playlist (403)', 'POST', `/api/playlists/${userPlaylist}/item`, 'admin', item(ebook)),
  write('add book', 'POST', `/api/playlists/${userPlaylist}/item`, 'user', item(ebook)),
  write('add podcast item without an episode (400)', 'POST', `/api/playlists/${adminPlaylist}/item`, 'admin', item(podcast)),
  write('add unknown episode (400)', 'POST', `/api/playlists/${adminPlaylist}/item`, 'admin', item(podcast, unknown)),
  write('add episode already in the playlist (400)', 'POST', `/api/playlists/${adminPlaylist}/item`, 'admin', item(podcast, episode1)),
  write('add episode', 'POST', `/api/playlists/${adminPlaylist}/item`, 'admin', item(podcast, episode2)),

  // DELETE /playlists/:id/item/:libraryItemId/:episodeId?
  write('remove item not in the playlist (404)', 'DELETE', `/api/playlists/${userPlaylist}/item/${unknown}`, 'user'),
  write('remove item as another user (403)', 'DELETE', `/api/playlists/${userPlaylist}/item/${ebook}`, 'admin'),
  write('remove first item (reorders the rest)', 'DELETE', `/api/playlists/${userPlaylist}/item/${solo}`, 'user'),
  write('remove episode', 'DELETE', `/api/playlists/${adminPlaylist}/item/${podcast}/${episode2}`, 'admin'),
  write('remove episode by its id only (any library item id)', 'DELETE', `/api/playlists/${adminPlaylist}/item/${unknown}/${episode2}`, 'admin'),

  // POST /playlists/:id/batch/add
  write('batch add without items (400)', 'POST', `/api/playlists/${userPlaylist}/batch/add`, 'user', {}),
  write('batch add, empty items (400)', 'POST', `/api/playlists/${userPlaylist}/batch/add`, 'user', { items: [] }),
  write('batch add, null entry (400)', 'POST', `/api/playlists/${userPlaylist}/batch/add`, 'user', { items: [null] }),
  write('batch add, unknown item (400)', 'POST', `/api/playlists/${userPlaylist}/batch/add`, 'user', { items: [item(unknown)] }),
  write('batch add, item of another library (400)', 'POST', `/api/playlists/${userPlaylist}/batch/add`, 'user', { items: [item(podcast, episode2)] }),
  write('batch add, everything already in it', 'POST', `/api/playlists/${userPlaylist}/batch/add`, 'user', { items: [item(book1)] }),
  write('batch add', 'POST', `/api/playlists/${userPlaylist}/batch/add`, 'user', { items: [item(book1), item(solo), item(ebook)] }),
  write('batch add episodes', 'POST', `/api/playlists/${adminPlaylist}/batch/add`, 'admin', { items: [item(podcast, episode2), item(podcast, episode1)] }),

  // POST /playlists/:id/batch/remove (no re-numbering)
  write('batch remove, empty items (400)', 'POST', `/api/playlists/${userPlaylist}/batch/remove`, 'user', { items: [] }),
  write('batch remove, nothing matches', 'POST', `/api/playlists/${userPlaylist}/batch/remove`, 'user', { items: [item(unknown)] }),
  write('batch remove', 'POST', `/api/playlists/${userPlaylist}/batch/remove`, 'user', { items: [item(book1), item(unknown)] }),
  write('batch remove episode', 'POST', `/api/playlists/${adminPlaylist}/batch/remove`, 'admin', { items: [item(podcast, episode1)] }),
  // The last entry goes: the playlist is deleted and the body is what was left (no items).
  write('remove last item removes the playlist', 'DELETE', `/api/playlists/${adminPlaylist}/item/${podcast}/${episode2}`, 'admin'),
  write('get the removed playlist (404)', 'GET', `/api/playlists/${adminPlaylist}`, 'admin'),

  // POST /playlists
  write('create without a name (400)', 'POST', '/api/playlists', 'user', { libraryId: booksLibrary, items: [item(book1)] }),
  write('create without a library (400)', 'POST', '/api/playlists', 'user', { name: 'Nope', items: [item(book1)] }),
  write('create with a non-string description (400)', 'POST', '/api/playlists', 'user', { name: 'Nope', libraryId: booksLibrary, description: 5 }),
  write('create in an inaccessible library (403)', 'POST', '/api/playlists', 'restricted', { name: 'Nope', libraryId: podcastsLibrary, items: [item(podcast, episode1)] }),
  write('create, item without libraryItemId (400)', 'POST', '/api/playlists', 'user', { name: 'Nope', libraryId: booksLibrary, items: [{}] }),
  write('create, episodes mixed with a book (400)', 'POST', '/api/playlists', 'user', { name: 'Nope', libraryId: podcastsLibrary, items: [item(podcast, episode1), item(podcast)] }),
  write('create, book items in a podcast library (400)', 'POST', '/api/playlists', 'user', { name: 'Nope', libraryId: podcastsLibrary, items: [item(book1)] }),
  write('create, unknown item (400)', 'POST', '/api/playlists', 'user', { name: 'Nope', libraryId: booksLibrary, items: [item(book1), item(unknown)] }),
  write('create, unknown episode (400)', 'POST', '/api/playlists', 'user', { name: 'Nope', libraryId: podcastsLibrary, items: [item(podcast, unknown)] }),
  write('create, the same episode twice (400)', 'POST', '/api/playlists', 'user', { name: 'Nope', libraryId: podcastsLibrary, items: [item(podcast, episode1), item(podcast, episode1)] }),
  // Sequelize builds `libraryId IN (...)` from an array: the items are found, then the create fails inside legacy's transaction.
  write('create with an array libraryId (500)', 'POST', '/api/playlists', 'user', { name: 'Nope', libraryId: [booksLibrary], items: [item(book1)] }),
  write('create with an array libraryId and no items (500)', 'POST', '/api/playlists', 'user', { name: 'Nope', libraryId: [booksLibrary] }),
  // A number or `true` passes legacy's checks for a user with access to every library; the create then fails on the libraryId foreign key (500 `Failed to create playlist`).
  write('create with a number libraryId and no items (500)', 'POST', '/api/playlists', 'user', { name: 'Nope', libraryId: 5 }),
  write('create with a true libraryId and no items (500)', 'POST', '/api/playlists', 'user', { name: 'Nope', libraryId: true }),
  write('create with books (the same book twice is kept twice)', 'POST', '/api/playlists', 'guest', { name: 'B <i>list</i>', libraryId: booksLibrary, description: 'Made by a case', items: [item(ebook), item(book1), item(ebook)] }, created),
  write('create with episodes', 'POST', '/api/playlists', 'admin', { name: 'Episodes', libraryId: podcastsLibrary, items: [item(podcast, episode2), item(podcast, episode1)] }, created),
  write('create without items', 'POST', '/api/playlists', 'user', { name: 'Alpha', libraryId: booksLibrary }, created),

  // POST /playlists/collection/:collectionId
  write('create from unknown collection (404)', 'POST', `/api/playlists/collection/${unknown}`, 'user'),
  write('create from a collection without books (400)', 'POST', `/api/playlists/collection/${emptyCollection}`, 'user'),
  write('create from a collection whose books are all hidden (404)', 'POST', `/api/playlists/collection/${fixtureCollection}`, 'tagged'),
  write('create from collection', 'POST', `/api/playlists/collection/${fixtureCollection}`, 'user', undefined, created),
  write('create from collection as guest (hidden book left out)', 'POST', `/api/playlists/collection/${fixtureCollection}`, 'guest', undefined, created),
  // Legacy registers this route after `/playlists/:id/item`, which matches first with id "collection".
  write('POST /playlists/collection/item hits the add-item route (404)', 'POST', '/api/playlists/collection/item', 'user', item(book1)),

  // Lists inside the group (mutates keeps them on this pair): sorted by name.
  write('list after creates as user', 'GET', '/api/playlists', 'user', undefined, [0, 1, 2, 3].flatMap((i) => [`/playlists/${i}/id`, `/playlists/${i}/lastUpdate`, `/playlists/${i}/createdAt`])),
  write('library list after creates as user', 'GET', `/api/libraries/${booksLibrary}/playlists`, 'user', undefined, [0, 1, 2, 3].flatMap((i) => [`/results/${i}/id`, `/results/${i}/lastUpdate`, `/results/${i}/createdAt`])),

  // DELETE /playlists/:id: the owner, no other permission
  write('delete as another user (403)', 'DELETE', `/api/playlists/${userPlaylist}`, 'root'),
  write('delete unknown (404)', 'DELETE', `/api/playlists/${unknown}`, 'user'),
  write('delete', 'DELETE', `/api/playlists/${userPlaylist}`, 'user')
]
