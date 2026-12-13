import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { Actor, ContractCase } from '../src/types'

// Ids come from the committed fixture so a rebuilt fixture keeps the cases valid.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const podcastItem = db.query<{ id: string }, []>("SELECT id FROM libraryItems WHERE mediaType = 'podcast'").get()!.id
const bookItem = db.query<{ id: string }, []>("SELECT id FROM libraryItems WHERE mediaType = 'book' ORDER BY rowid").get()!.id
const episodeId = (title: string) => db.query<{ id: string }, [string]>('SELECT id FROM podcastEpisodes WHERE title = ?').get(title)!.id
// Episode One is the only entry of `admin`'s "Podcast Playlist" and has `user`'s progress (S2 fixture)
const ep1 = episodeId('Episode One')
const ep2 = episodeId('Episode Two')
const rowIndex = (table: string, id: string) => db.query<{ n: number }, [string]>(`SELECT COUNT(*) AS n FROM ${table} WHERE rowid < (SELECT rowid FROM ${table} WHERE id = ?)`).get(id)!.n
const itemRow = rowIndex('libraryItems', podcastItem)
const ep1Row = rowIndex('podcastEpisodes', ep1)
const ep2Row = rowIndex('podcastEpisodes', ep2)
const guest = db.query<{ id: string }, []>("SELECT id FROM users WHERE username = 'guest'").get()!.id
db.close()

const unknown = '00000000-0000-4000-8000-000000000000'
const actors: Actor[] = ['root', 'admin', 'user', 'restricted', 'guest', 'tagged', 'apikey', 'anon']
const episodePath = (id: string, item = podcastItem) => `/api/podcasts/${item}/episode/${id}`
const entry = (episodeId: string, libraryItemId = podcastItem) => ({ libraryItemId, episodeId })
const post = (name: string, urlPath: string, as: Actor, body?: unknown): ContractCase => ({ name: `podcasts: ${name}`, method: 'POST', path: urlPath, as, ...(body === undefined ? {} : { body }) })

// The episode row's and the answer's `updatedAt` are the time of the write.
const ep1Updated = [`/podcastEpisodes/${ep1Row}/updatedAt`]
const patch = (name: string, as: Actor, body: unknown, allow: string[] = []): ContractCase => ({
  name: `podcasts: patch episode ${name}`,
  method: 'PATCH',
  path: episodePath(ep1),
  as,
  body,
  mutates: true,
  dbTables: ['podcastEpisodes'],
  allow
})

// A delete writes the episode, its progress, the item's libraryFiles and the podcast's numEpisodes, and empties `admin`'s playlist.
const deleteTables = ['podcastEpisodes', 'mediaProgresses', 'libraryItems', 'podcasts', 'playlists', 'playlistMediaItems']
// The item's and the podcast's `updatedAt` are the time of the write.
const deleteRows = [`/libraryItems/${itemRow}/updatedAt`, '/podcasts/0/updatedAt']

// Legacy names the zip after `Date.now()`.
const zipMask = { 'content-disposition': 'PodcastEpisodes-\\d+' }

export const cases: ContractCase[] = [
  // --- GET /podcasts/:id/episode/:episodeId: the podcast middleware (404, 500 for a book, 403), then the episode ---
  ...actors.map((as): ContractCase => ({ name: `podcasts: get episode as ${as}`, method: 'GET', path: episodePath(ep1), as })),
  { name: 'podcasts: get unknown episode (404)', method: 'GET', path: episodePath(unknown), as: 'admin' },
  { name: 'podcasts: get episode of an unknown item (404)', method: 'GET', path: episodePath(ep1, unknown), as: 'admin' },
  // Legacy quirk: a book item is a 500, not a 404
  { name: 'podcasts: get episode of a book item (500)', method: 'GET', path: episodePath(ep1, bookItem), as: 'admin' },
  { name: 'podcasts: get episode of a book item as restricted (500 before access)', method: 'GET', path: episodePath(ep1, bookItem), as: 'restricted' },

  // --- PATCH /podcasts/:id/episode/:episodeId: canUpdate ---
  patch('title and season', 'admin', { title: 'Renamed One', season: '2' }, [...ep1Updated, '/media/episodes/0/updatedAt']),
  patch(
    'every supported field',
    'root',
    {
      subtitle: '<b>Sub</b><script>x()</script>',
      description: '<p>Hello <iframe src="x"></iframe>world</p>',
      pubDate: 'Mon, 02 Dec 2024 10:00:00 GMT',
      episode: '7',
      episodeType: 'bonus',
      enclosure: { url: 'https://example.com/ep.mp3', type: 'audio/mpeg', length: '12345.9' },
      chapters: [{ id: 0, start: 0, end: 10, title: 'Intro' }],
      publishedAt: 1733133600000,
      // ignored: unsupported key, a non-string string field, bad chapters
      index: 9,
      title: 5,
      guid: 'nope'
    },
    [...ep1Updated, '/media/episodes/0/updatedAt']
  ),
  patch('enclosure null and a bad chapter list', 'admin', { enclosure: null, chapters: [{ start: 0 }] }),
  patch('with the stored title (no change)', 'admin', { title: 'Episode One' }),
  patch('with an empty body', 'admin', {}),
  patch('with a malformed JSON body (400)', 'admin', '{not json'),
  patch('as user (403)', 'user', { title: 'x' }),
  patch('as guest (403)', 'guest', { title: 'x' }),
  patch('as restricted (403)', 'restricted', { title: 'x' }),
  patch('as anon (401)', 'anon', { title: 'x' }),
  { name: 'podcasts: patch unknown episode (404)', method: 'PATCH', path: episodePath(unknown), as: 'admin', body: { title: 'x' } },

  // --- DELETE /podcasts/:id/episode/:episodeId: canDelete (root only; `admin` has no delete permission) ---
  {
    name: 'podcasts: delete episode (soft)',
    method: 'DELETE',
    path: episodePath(ep1),
    as: 'root',
    mutates: true,
    dbTables: deleteTables,
    files: ['<MEDIA>/podcasts/Fixture Podcast/ep1.mp3'],
    allow: [...deleteRows, '/updatedAt']
  },
  {
    name: 'podcasts: delete episode with hard=1',
    method: 'DELETE',
    path: `${episodePath(ep1)}?hard=1`,
    as: 'root',
    mutates: true,
    dbTables: deleteTables,
    files: ['<MEDIA>/podcasts/Fixture Podcast/ep1.mp3', '<MEDIA>/podcasts/Fixture Podcast/ep2.mp3'],
    allow: [...deleteRows, '/updatedAt']
  },
  { name: 'podcasts: delete episode as admin (403)', method: 'DELETE', path: episodePath(ep1), as: 'admin' },
  { name: 'podcasts: delete episode as user (403)', method: 'DELETE', path: episodePath(ep1), as: 'user' },
  { name: 'podcasts: delete unknown episode (404)', method: 'DELETE', path: episodePath(unknown), as: 'root' },

  // --- GET /podcasts/:id/search-episode: the checks before the feed (the stub-feed cases need A2: pending/podcasts-needs-items.ts) ---
  // The fixture podcast has no feed URL: 400 for every actor who may see it (restricted 403, anon 401)
  ...actors.map((as): ContractCase => ({ name: `podcasts: search episode without a feed URL as ${as}`, method: 'GET', path: `/api/podcasts/${podcastItem}/search-episode?title=one`, as })),
  { name: 'podcasts: search episode of a book item (500)', method: 'GET', path: `/api/podcasts/${bookItem}/search-episode?title=one`, as: 'admin' },
  { name: 'podcasts: search episode of an unknown item (404)', method: 'GET', path: `/api/podcasts/${unknown}/search-episode?title=one`, as: 'admin' },

  // --- POST /podcasts/episodes/batch/get: no permission beyond item access ---
  post('batch get as user, in request order', '/api/podcasts/episodes/batch/get', 'user', { episodes: [entry(ep2), entry(ep1)] }),
  post('batch get as tagged', '/api/podcasts/episodes/batch/get', 'tagged', { episodes: [entry(ep1)] }),
  ...(['root', 'guest', 'apikey'] as const).map((as) => post(`batch get as ${as}`, '/api/podcasts/episodes/batch/get', as, { episodes: [entry(ep1)] })),
  post('batch get skips unknown episodes, unknown and book items', '/api/podcasts/episodes/batch/get', 'admin', { episodes: [entry(unknown), entry(ep1, bookItem), entry(ep1, unknown), entry(ep2)] }),
  post('batch get as restricted (403)', '/api/podcasts/episodes/batch/get', 'restricted', { episodes: [entry(ep1)] }),
  post('batch get as anon (401)', '/api/podcasts/episodes/batch/get', 'anon', { episodes: [entry(ep1)] }),
  post('batch get without episodes (400)', '/api/podcasts/episodes/batch/get', 'admin', {}),
  post('batch get with an empty list (400)', '/api/podcasts/episodes/batch/get', 'admin', { episodes: [] }),
  post('batch get with an entry missing its episode id (400)', '/api/podcasts/episodes/batch/get', 'admin', { episodes: [{ libraryItemId: podcastItem }] }),
  post('batch get with a non-string id (400)', '/api/podcasts/episodes/batch/get', 'admin', { episodes: [{ libraryItemId: podcastItem, episodeId: 5 }] }),
  post('batch get with a duplicate entry (400)', '/api/podcasts/episodes/batch/get', 'admin', { episodes: [entry(ep1), entry(ep2), entry(ep1)] }),

  // --- POST /podcasts/episodes/batch/update: canUpdate; the body is the array ---
  {
    ...post('batch update two episodes', '/api/podcasts/episodes/batch/update', 'admin', [
      { ...entry(ep1), payload: { title: 'Batch One', description: '<p>ok<script>x()</script></p>' } },
      { ...entry(ep2), payload: { season: '3' } },
      { ...entry(unknown), payload: { title: 'skipped' } }
    ]),
    mutates: true,
    dbTables: ['podcastEpisodes'],
    allow: [...ep1Updated, `/podcastEpisodes/${ep2Row}/updatedAt`]
  },
  { ...post('batch update without changes', '/api/podcasts/episodes/batch/update', 'admin', [{ ...entry(ep1), payload: { title: 'Episode One', index: 3 } }]), mutates: true, dbTables: ['podcastEpisodes'] },
  post('batch update of unknown episodes (404)', '/api/podcasts/episodes/batch/update', 'admin', [{ ...entry(unknown), payload: { title: 'x' } }]),
  post('batch update without payload (400)', '/api/podcasts/episodes/batch/update', 'admin', [entry(ep1)]),
  post('batch update with a non-object payload (400)', '/api/podcasts/episodes/batch/update', 'admin', [{ ...entry(ep1), payload: 'x' }]),
  post('batch update with an object body (400)', '/api/podcasts/episodes/batch/update', 'admin', { episodes: [{ ...entry(ep1), payload: { title: 'x' } }] }),
  post('batch update with a duplicate entry (400)', '/api/podcasts/episodes/batch/update', 'admin', [
    { ...entry(ep1), payload: {} },
    { ...entry(ep1), payload: {} }
  ]),
  post('batch update as user (403)', '/api/podcasts/episodes/batch/update', 'user', [{ ...entry(ep1), payload: { title: 'x' } }]),
  post('batch update as guest (403)', '/api/podcasts/episodes/batch/update', 'guest', [{ ...entry(ep1), payload: { title: 'x' } }]),

  // --- POST /podcasts/episodes/batch/delete: canDelete ---
  {
    ...post('batch delete one episode', '/api/podcasts/episodes/batch/delete', 'root', { episodes: [entry(ep1), entry(unknown)] }),
    mutates: true,
    dbTables: deleteTables,
    files: ['<MEDIA>/podcasts/Fixture Podcast/ep1.mp3'],
    allow: deleteRows
  },
  {
    ...post('batch delete both episodes with hard=1', '/api/podcasts/episodes/batch/delete?hard=1', 'root', { episodes: [entry(ep2), entry(ep1)] }),
    mutates: true,
    dbTables: deleteTables,
    files: ['<MEDIA>/podcasts/Fixture Podcast/ep1.mp3', '<MEDIA>/podcasts/Fixture Podcast/ep2.mp3'],
    allow: deleteRows
  },
  post('batch delete of unknown episodes (404)', '/api/podcasts/episodes/batch/delete', 'root', { episodes: [entry(unknown)] }),
  post('batch delete with an empty list (400)', '/api/podcasts/episodes/batch/delete', 'root', { episodes: [] }),
  post('batch delete as admin (403)', '/api/podcasts/episodes/batch/delete', 'admin', { episodes: [entry(ep1)] }),

  // --- POST /podcasts/episodes/batch/download: canDownload (every fixture user has it: the 403 is pending/podcasts-needs-users-auth.ts) ---
  // One episode only: legacy's archiver adds files in the order their stat calls finish, so a two-file zip can come in either order.
  { ...post('batch download one episode as user', '/api/podcasts/episodes/batch/download', 'user', { episodes: [entry(ep1)] }), headerMasks: zipMask },
  post('batch download of unknown episodes (404)', '/api/podcasts/episodes/batch/download', 'user', { episodes: [entry(unknown)] }),
  post('batch download as restricted (403)', '/api/podcasts/episodes/batch/download', 'restricted', { episodes: [entry(ep1)] }),
  post('batch download with an empty list (400)', '/api/podcasts/episodes/batch/download', 'guest', { episodes: [] })
]

// GET /podcasts/:id/search-episode past the feed URL check: the setup points the podcast at the stub feed with A2's `PATCH /items/:id/media`.
const withStubFeed = {
  env: { SSRF_REQUEST_FILTER_WHITELIST: '127.0.0.1' },
  setup: [{ method: 'PATCH' as const, path: `/api/items/${podcastItem}/media`, as: 'root' as const, body: { metadata: { feedUrl: '{{stubOrigin}}/podcasts/feed.xml' } } }]
}
cases.push(
  { name: 'podcasts: search episode in the stub feed', method: 'GET', path: `/api/podcasts/${podcastItem}/search-episode?title=beginning`, as: 'user', ...withStubFeed },
  { name: 'podcasts: search episode with no match', method: 'GET', path: `/api/podcasts/${podcastItem}/search-episode?title=zzzzqqqq`, as: 'user', ...withStubFeed },
  { name: 'podcasts: search episode without title (500)', method: 'GET', path: `/api/podcasts/${podcastItem}/search-episode`, as: 'user', ...withStubFeed },
  { name: 'podcasts: search episode with a repeated title (500)', method: 'GET', path: `/api/podcasts/${podcastItem}/search-episode?title=a&title=b`, as: 'user', ...withStubFeed },
  // every fixture user may download: A3's `PATCH /users/:id` takes the permission away
  {
    ...post('batch download without the download permission (403)', '/api/podcasts/episodes/batch/download', 'guest', { episodes: [entry(ep1)] }),
    setup: [{ method: 'PATCH', path: `/api/users/${guest}`, as: 'root', body: { permissions: { download: false } } }]
  }
)
