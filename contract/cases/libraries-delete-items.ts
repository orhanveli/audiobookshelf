// Library writes that remove items through A2's `handleDeleteLibraryItem` / `checkRemoveEmptySeries` / `checkRemoveAuthorsWithNoBooks`.
// The denied-actor DELETE cases and the unknown-library 404 are in libraries-writes.ts; the calls are also pinned in server/test/libraries/writes.test.ts.
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../src/types'

const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const idOf = (mediaType: string) => db.query<{ id: string }, [string]>('SELECT id FROM libraries WHERE mediaType = ?').get(mediaType)!.id
const books = idOf('book')
const itemIds = (libraryId: string) => db.query<{ id: string }, [string]>('SELECT id FROM libraryItems WHERE libraryId = ?').all(libraryId).map((r) => r.id)
const bookItems = itemIds(books)
const podcasts = idOf('podcast')
const podcastItems = itemIds(podcasts)
db.close()

// What A2's `handleDeleteLibraryItem` writes besides the items: progress, playlists, feeds, collection links; and the item's metadata folder.
const dbTables = ['libraries', 'libraryFolders', 'libraryItems', 'books', 'bookAuthors', 'bookSeries', 'authors', 'series', 'podcasts', 'podcastEpisodes', 'collections', 'collectionBooks', 'playbackSessions', 'mediaProgresses', 'playlists', 'playlistMediaItems', 'feeds', 'feedEpisodes']
// `resetDisplayOrder` touches the surviving library's `updatedAt` and the nulled sessions' `updatedAt` carry the time of the write (allowed); the item's metadata folder goes with it (the harness compares files, not directories)
const metaOf = (ids: string[]) => ids.map((id) => `<METADATA>/items/${id}/metadata.json`)
export const cases: ContractCase[] = [
  // removing the only folder removes every item under it, then the authors and series left empty; the library row itself is not written (no `allow` for its time)
  // `series` and `authors` are left out of this case on purpose: legacy's `LibraryItem` afterDestroy hook destroys the book WITHOUT awaiting,
  // so `checkRemoveEmptySeries` / `checkRemoveAuthorsWithNoBooks` can run while the book (and its bookSeries/bookAuthors rows) still exist and
  // then keep an empty series or author (seen once in CI). The port awaits, so it always removes them. That outcome is pinned in
  // server/test/libraries/writes.test.ts (real A2 cleanup) and in porting/libraries.md; every other table is still compared.
  { name: 'libraries: update, remove a folder and its items', method: 'PATCH', path: `/api/libraries/${books}`, as: 'admin', body: { folders: [] }, mutates: true, dbTables: dbTables.filter((t) => t !== 'series' && t !== 'authors'), files: metaOf(bookItems) },
  { name: 'libraries: delete book library', method: 'DELETE', path: `/api/libraries/${books}`, as: 'admin', mutates: true, dbTables, files: metaOf(bookItems), allow: ['/libraries/0/updatedAt', '/playbackSessions/0/updatedAt', '/playbackSessions/1/updatedAt'] },
  { name: 'libraries: delete podcast library', method: 'DELETE', path: `/api/libraries/${podcasts}`, as: 'root', mutates: true, dbTables, files: metaOf(podcastItems), allow: ['/playbackSessions/2/updatedAt'] }
]
