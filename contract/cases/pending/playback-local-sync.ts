// Never loaded (`cases/pending/` is not discovered). INTENDED DEVIATIONS, not missing routes: legacy and this server differ
// on purpose (legacy security bugs fixed, P2-R24; rows in server/porting/playback.md), so these cases will never match.
// They document what each server does; run one by moving it under `contract/cases/` and expect exactly the diff noted.
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../../src/types'

const db = new Database(path.resolve(import.meta.dir, '../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const userSession = db.query<{ id: string }, []>('SELECT id FROM playbackSessions ORDER BY rowid').get()!.id // `user`'s closed session
const book1 = db.query<{ id: string }, []>("SELECT li.id FROM libraryItems li JOIN books b ON b.id = li.mediaId WHERE b.title = 'Book 1'").get()!.id // tag `adult`: hidden from `tagged`
const podcast = db.query<{ id: string }, []>('SELECT li.id FROM libraryItems li JOIN podcasts p ON p.id = li.mediaId').get()!.id // not in `restricted`'s libraries
const ep1 = db.query<{ id: string }, []>("SELECT id FROM podcastEpisodes WHERE title = 'Episode One'").get()!.id
db.close()

const local = { libraryItemId: book1, episodeId: null, mediaType: 'book', playMethod: 3, mediaPlayer: 'exoplayer', timeListening: 30, startTime: 0, currentTime: 5, startedAt: 1796760000000, updatedAt: 1796760030000 }

export const playbackLocalSyncPending: ContractCase[] = [
  // Legacy: 200, writes currentTime/timeListening/updatedAt/date into `user`'s row. Here: 500 `Media item not found`, row unchanged.
  { name: "sessions: local, another user's session id (intended deviation)", method: 'POST', path: '/api/session/local', as: 'admin', body: { ...local, id: userSession }, mutates: true, dbTables: ['playbackSessions'] },
  // Legacy: `{ results: [{ id, success: true, progressSynced: true }] }` (the caller's own progress), and `user`'s row is overwritten. Here: `{ id, success: false, error: 'Media item not found' }`.
  { name: "sessions: local-all, another user's session id (intended deviation)", method: 'POST', path: '/api/session/local-all', as: 'admin', body: { sessions: [{ ...local, id: userSession }] }, mutates: true, dbTables: ['playbackSessions'] },
  // Legacy: 200 and a new session row with Book 1's title and metadata (progress refused, 403 result). Here: 500 `Media item not found`, no row.
  { name: 'sessions: local, hidden item as tagged (intended deviation)', method: 'POST', path: '/api/session/local', as: 'tagged', body: { ...local, id: 'play_local_contract_hidden' }, mutates: true, dbTables: ['playbackSessions'] },
  // Legacy: success true and a stored episode session from a library `restricted` cannot access. Here: success false, no row.
  { name: 'sessions: local-all, inaccessible library as restricted (intended deviation)', method: 'POST', path: '/api/session/local-all', as: 'restricted', body: { sessions: [{ ...local, id: 'play_local_contract_lib', libraryItemId: podcast, episodeId: ep1, mediaType: 'podcast' }] }, mutates: true, dbTables: ['playbackSessions'] }
]
