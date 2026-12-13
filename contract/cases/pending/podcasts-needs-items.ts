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

const createdRows = [...['id', 'ino', 'mediaId', 'mtime', 'ctime', 'birthtime', 'createdAt', 'updatedAt', 'libraryFiles'].map((col) => `/libraryItems/4/${col}`), ...['id', 'lastEpisodeCheck', 'createdAt', 'updatedAt'].map((col) => `/podcasts/1/${col}`)]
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

// PENDING: `GET /podcasts/:id/search-episode` past the feed URL check needs a podcast with a feed URL; the setup sets it with A2's
// `PATCH /items/:id/media`, not merged yet. Move into contract/cases/podcasts-episodes.ts when it is. The search itself is pinned meanwhile
// in server/test/podcasts/episodes.test.ts.
const fixture = new Database(path.resolve(import.meta.dir, '../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const podcastItem = fixture.query<{ id: string }, []>("SELECT id FROM libraryItems WHERE mediaType = 'podcast'").get()!.id
fixture.close()
const withStubFeed = {
  env: { SSRF_REQUEST_FILTER_WHITELIST: '127.0.0.1' },
  setup: [{ method: 'PATCH' as const, path: `/api/items/${podcastItem}/media`, as: 'root' as const, body: { metadata: { feedUrl: '{{stubOrigin}}/podcasts/feed.xml' } } }]
}
cases.push(
  { name: 'podcasts: search episode in the stub feed', method: 'GET', path: `/api/podcasts/${podcastItem}/search-episode?title=beginning`, as: 'user', ...withStubFeed },
  { name: 'podcasts: search episode with no match', method: 'GET', path: `/api/podcasts/${podcastItem}/search-episode?title=zzzzqqqq`, as: 'user', ...withStubFeed },
  { name: 'podcasts: search episode without title (500)', method: 'GET', path: `/api/podcasts/${podcastItem}/search-episode`, as: 'user', ...withStubFeed },
  { name: 'podcasts: search episode with a repeated title (500)', method: 'GET', path: `/api/podcasts/${podcastItem}/search-episode?title=a&title=b`, as: 'user', ...withStubFeed }
)

// PENDING (A6.3): `GET /podcasts/:id/checknew` past the feed URL check, set by the same A2 setup. Legacy hands the new episodes to its
// download queue (not observable over HTTP; the port call is pinned in server/test/podcasts/check-new.test.ts) and writes
// `lastEpisodeCheck` and both `updatedAt`s at request time. The fixture podcast's episodes have no guid or enclosure URL, so every
// dated stub episode is new; the undated one never is.
// When these go live: the queued downloads run after the answer, so their outcome races the DB snapshot, and the stub feed's
// enclosures (`https://example.com/stub/episode-*.mp3`) leave the stub. Either serve them from the stub (feed enclosures on
// `{{stubOrigin}}`) or confirm the runner has no outbound access and both sides fail the same way.
const itemRow = (() => {
  const d = new Database(path.resolve(import.meta.dir, '../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
  const n = d.query<{ n: number }, [string]>('SELECT COUNT(*) AS n FROM libraryItems WHERE rowid < (SELECT rowid FROM libraryItems WHERE id = ?)').get(podcastItem)!.n
  d.close()
  return n
})()
const checkNew = (name: string, query: string): ContractCase => ({
  name: `podcasts: checknew ${name}`,
  method: 'GET',
  path: `/api/podcasts/${podcastItem}/checknew${query}`,
  as: 'admin',
  ...withStubFeed,
  mutates: true,
  dbTables: ['podcasts', 'libraryItems'],
  allow: ['/podcasts/0/lastEpisodeCheck', '/podcasts/0/updatedAt', `/libraryItems/${itemRow}/updatedAt`]
})
cases.push(checkNew('in the stub feed', ''), checkNew('with limit 1', '?limit=1'), checkNew('with an empty limit (no limit)', '?limit='), checkNew('with a non-numeric limit (3)', '?limit=x'))
