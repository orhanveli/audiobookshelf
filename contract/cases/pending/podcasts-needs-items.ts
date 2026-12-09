// PENDING: `POST /podcasts` with a cover URL downloads it through A2's `uploadCoverFromUrl` (`deps.areas.items`, legacy
// `CoverManager.downloadCoverFromUrlNew(url, id, path, true)`), not merged yet. Move into contract/cases/podcasts-create.ts when it is.
// Legacy forces the cover into the podcast folder (`forceLibraryItemFolder`), whatever `storeCoverWithItem` says: A2's call must honour
// the third argument A6 passes (server/src/services/podcasts/create.ts). The call is pinned meanwhile in server/test/podcasts/create.test.ts.
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../../src/types'

const db = new Database(path.resolve(import.meta.dir, '../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const podcastsLibrary = db.query<{ id: string }, []>("SELECT id FROM libraries WHERE mediaType = 'podcast'").get()!.id
const podcastsFolder = db.query<{ id: string }, [string]>('SELECT id FROM libraryFolders WHERE libraryId = ?').get(podcastsLibrary)!.id
db.close()

const createdRows = [
  ...['id', 'ino', 'mediaId', 'mtime', 'ctime', 'birthtime', 'createdAt', 'updatedAt', 'libraryFiles'].map((col) => `/libraryItems/4/${col}`),
  ...['id', 'lastEpisodeCheck', 'createdAt', 'updatedAt'].map((col) => `/podcasts/1/${col}`)
]
const createdResponse = ['/id', '/ino', '/mediaId', '/addedAt', '/updatedAt', '/mtimeMs', '/ctimeMs', '/birthtimeMs', '/media/id', '/media/libraryItemId', '/media/lastEpisodeCheck', '/libraryFiles/0/ino', '/libraryFiles/0/addedAt', '/libraryFiles/0/updatedAt']

export const cases: ContractCase[] = [
  {
    name: 'podcasts: create with a cover URL from the stub',
    method: 'POST',
    path: '/api/podcasts',
    as: 'admin',
    body: { libraryId: podcastsLibrary, folderId: podcastsFolder, path: '{{media}}/podcasts/Covered', media: { metadata: { title: 'Covered', imageUrl: '{{stubOrigin}}/podcasts/cover.jpg' } } },
    env: { SSRF_REQUEST_FILTER_WHITELIST: '127.0.0.1' },
    mutates: true,
    dbTables: ['libraryItems', 'podcasts', 'podcastEpisodes'],
    files: ['<MEDIA>/podcasts/Covered/cover.jpg'],
    allow: [...createdResponse, ...createdRows]
  }
]
