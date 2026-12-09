// PENDING: these routes remove library items through A2's `handleDeleteLibraryItem` / `checkRemoveEmptySeries` /
// `checkRemoveAuthorsWithNoBooks` (`deps.areas.items`), not merged yet. Move to contract/cases/ (into libraries-writes.ts) when it is.
// The denied-actor DELETE cases and the unknown-library 404 are live in libraries-writes.ts.
// The calls themselves are pinned meanwhile in server/test/libraries/writes.test.ts with a fake of A2's interface.
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../../src/types'

const db = new Database(path.resolve(import.meta.dir, '../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const idOf = (mediaType: string) => db.query<{ id: string }, [string]>('SELECT id FROM libraries WHERE mediaType = ?').get(mediaType)!.id
const books = idOf('book')
const podcasts = idOf('podcast')
db.close()

// What A2's `handleDeleteLibraryItem` writes besides the items: progress, playlists, feeds, collection links; and the item's metadata folder.
const dbTables = ['libraries', 'libraryFolders', 'libraryItems', 'books', 'bookAuthors', 'bookSeries', 'authors', 'series', 'podcasts', 'podcastEpisodes', 'collections', 'collectionBooks', 'playbackSessions', 'mediaProgresses', 'playlists', 'playlistMediaItems', 'feeds', 'feedEpisodes']
const files = ['<METADATA>/items']
export const cases: ContractCase[] = [
  // removing the only folder removes every item under it, then the authors and series left empty; the library row itself is not written (no `allow` for its time)
  { name: 'libraries: update, remove a folder and its items', method: 'PATCH', path: `/api/libraries/${books}`, as: 'admin', body: { folders: [] }, mutates: true, dbTables, files },
  { name: 'libraries: delete book library', method: 'DELETE', path: `/api/libraries/${books}`, as: 'admin', mutates: true, dbTables, files },
  { name: 'libraries: delete podcast library', method: 'DELETE', path: `/api/libraries/${podcasts}`, as: 'root', mutates: true, dbTables, files }
]
