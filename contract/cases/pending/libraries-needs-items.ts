// PENDING: these routes remove library items through A2's `handleDeleteLibraryItem` / `checkRemoveEmptySeries` /
// `checkRemoveAuthorsWithNoBooks` (`deps.areas.items`), not merged yet. Move to contract/cases/ (into libraries-writes.ts) when it is.
// The calls themselves are pinned meanwhile in server/test/libraries/writes.test.ts with a fake of A2's interface.
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { Actor, ContractCase } from '../../src/types'

const db = new Database(path.resolve(import.meta.dir, '../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const idOf = (mediaType: string) => db.query<{ id: string }, [string]>('SELECT id FROM libraries WHERE mediaType = ?').get(mediaType)!.id
const books = idOf('book')
const podcasts = idOf('podcast')
db.close()

const dbTables = ['libraries', 'libraryFolders', 'libraryItems', 'books', 'bookAuthors', 'bookSeries', 'authors', 'series', 'podcasts', 'podcastEpisodes', 'collections', 'playbackSessions']
export const cases: ContractCase[] = [
  // removing the only folder removes every item under it, then the authors and series left empty
  { name: 'libraries: update, remove a folder and its items', method: 'PATCH', path: `/api/libraries/${books}`, as: 'admin', body: { folders: [] }, mutates: true, dbTables, allow: ['/lastUpdate', '/libraries/0/updatedAt'] },
  { name: 'libraries: delete book library', method: 'DELETE', path: `/api/libraries/${books}`, as: 'admin', mutates: true, dbTables },
  { name: 'libraries: delete podcast library', method: 'DELETE', path: `/api/libraries/${podcasts}`, as: 'root', mutates: true, dbTables },
  ...(['user', 'restricted', 'guest', 'tagged', 'anon'] as Actor[]).map((as): ContractCase => ({ name: `libraries: delete as ${as}`, method: 'DELETE', path: `/api/libraries/${books}`, as }))
]
