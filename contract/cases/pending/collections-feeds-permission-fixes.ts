import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../../src/types'

// Intended deviations, not pending ports: legacy shows these books, the new server hides them (porting/collections-feeds.md,
// "Collection books a user may see" and "Playlist entries the owner may not access"). The fixed behaviour is unit-pinned in
// server/test/collections-feeds/collections.test.ts and playlists.test.ts.
// The collection cases need an allow-list user: the setup turns `tagged` into one through A3's `PATCH /api/users/:id`. A3 is merged, so they
// run, but they show the intended diff (Book Solo, untagged, is in legacy's body only). The file stays here, never registered, because every
// case in it differs from legacy by design and would always fail the parity run.
const db = new Database(path.resolve(import.meta.dir, '../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const fixture = db.query<{ id: string }, []>("SELECT id FROM collections WHERE name = 'Fixture Collection'").get()!.id
const booksLibrary = db.query<{ id: string }, []>("SELECT id FROM libraries WHERE mediaType = 'book'").get()!.id
const tagged = db.query<{ id: string }, []>("SELECT id FROM users WHERE username = 'tagged'").get()!.id
const itemTitled = (title: string) => db.query<{ id: string }, [string]>('SELECT li.id FROM libraryItems li JOIN books b ON b.id = li.mediaId WHERE b.title = ?').get(title)!.id
const book1 = itemTitled('Book 1')
const ebook = itemTitled('Ebook Only')
const solo = itemTitled('Book Solo')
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
  { name: 'collections: library list as an allow-list user', method: 'GET', path: `/api/libraries/${booksLibrary}/collections`, as: 'tagged', setup: allowList },
  // Runnable as is (they diff on purpose): legacy lets `tagged` (tag `adult` blocked) and `guest` (no explicit content) put a book they
  // may not open into their own playlist, then shows it in full.
  {
    name: 'playlists: create with a book the user may not access (tagged, Book 1)',
    method: 'POST',
    path: '/api/playlists',
    as: 'tagged',
    body: { name: 'Mine', libraryId: booksLibrary, items: [{ libraryItemId: book1 }, { libraryItemId: ebook }] },
    mutates: true,
    dbTables: ['playlists', 'playlistMediaItems'],
    // The new playlist: random id and the create time on each server.
    allow: ['/id', '/lastUpdate', '/createdAt', '/playlists/2/id', '/playlists/2/createdAt', '/playlists/2/updatedAt', ...[3, 4].flatMap((i) => [`/playlistMediaItems/${i}/id`, `/playlistMediaItems/${i}/createdAt`, `/playlistMediaItems/${i}/playlistId`])]
  },
  {
    name: 'playlists: create with an explicit book (guest, Book Solo)',
    method: 'POST',
    path: '/api/playlists',
    as: 'guest',
    body: { name: 'Guest', libraryId: booksLibrary, items: [{ libraryItemId: solo }] },
    mutates: true,
    dbTables: ['playlists', 'playlistMediaItems'],
    // The new playlist: random id and the create time on each server.
    allow: ['/id', '/lastUpdate', '/createdAt', '/playlists/2/id', '/playlists/2/createdAt', '/playlists/2/updatedAt', '/playlistMediaItems/3/id', '/playlistMediaItems/3/createdAt', '/playlistMediaItems/3/playlistId']
  }
]
