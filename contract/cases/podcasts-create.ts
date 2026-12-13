import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { Actor, ContractCase } from '../src/types'

// Ids come from the committed fixture so a rebuilt fixture keeps the cases valid.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const libraryOf = (mediaType: string) => db.query<{ id: string }, [string]>('SELECT id FROM libraries WHERE mediaType = ?').get(mediaType)!.id
const folderOf = (libraryId: string) => db.query<{ id: string }, [string]>('SELECT id FROM libraryFolders WHERE libraryId = ?').get(libraryId)!.id
const booksLibrary = libraryOf('book')
const podcastsLibrary = libraryOf('podcast')
const booksFolder = folderOf(booksLibrary)
const podcastsFolder = folderOf(podcastsLibrary)
db.close()

const unknown = '00000000-0000-4000-8000-000000000000'
const actors: Actor[] = ['root', 'admin', 'user', 'restricted', 'guest', 'tagged', 'apikey', 'anon']
// The stub serves 127.0.0.1, which the SSRF filter refuses unless whitelisted.
const whitelist = { SSRF_REQUEST_FILTER_WHITELIST: '127.0.0.1' }

const OPML_TEXT = `<?xml version="1.0"?><opml version="2.0"><body>
<outline type="rss" text="One" xmlUrl="https://example.com/one.xml"/>
<outline text="Group"><outline type="rss" title="Two" xmlUrl="https://example.com/two.xml?a=1&amp;b=2"/><outline type="rss" text="No url"/></outline>
<outline type="link" text="Skipped" xmlUrl="https://example.com/link.xml"/>
</body></opml>`

const post = (name: string, urlPath: string, as: Actor, body?: unknown): ContractCase => ({ name: `podcasts: ${name}`, method: 'POST', path: urlPath, as, ...(body === undefined ? {} : { body }) })
const feedCase = (name: string, as: Actor, body: unknown): ContractCase => ({ ...post(name, '/api/podcasts/feed', as, body), env: whitelist, pairGroup: 'podcasts-feed' })

// POST /podcasts that writes: a new library item and podcast row each (random uuids, the folder's inode and times, the insert time).
const dbTables = ['libraryItems', 'podcasts', 'podcastEpisodes']
const createdRows = (item: number, podcast: number) => [...['id', 'ino', 'mediaId', 'mtime', 'ctime', 'birthtime', 'createdAt', 'updatedAt'].map((col) => `/libraryItems/${item}/${col}`), ...['id', 'lastEpisodeCheck', 'createdAt', 'updatedAt'].map((col) => `/podcasts/${podcast}/${col}`)]
// The same random and time values in the response (`toOldJSONExpanded`).
const createdResponse = ['/id', '/ino', '/mediaId', '/addedAt', '/updatedAt', '/mtimeMs', '/ctimeMs', '/birthtimeMs', '/media/id', '/media/libraryItemId', '/media/lastEpisodeCheck']
const create = (name: string, body: unknown, allow: string[]): ContractCase => ({
  ...post(name, '/api/podcasts', 'admin', body),
  mutates: true,
  pairGroup: 'podcasts-create',
  dbTables,
  allow
})
const opmlAfterCreates = (as: Actor, after: string): ContractCase => ({ name: `podcasts: opml after ${after} as ${as}`, method: 'GET', path: `/api/libraries/${podcastsLibrary}/opml`, as, mutates: true, pairGroup: 'podcasts-create' })

export const cases: ContractCase[] = [
  // --- POST /podcasts/feed: admin only, then the URL, then the guarded fetch ---
  feedCase('feed from the stub as admin', 'admin', { rssFeed: '{{stubOrigin}}/podcasts/feed.xml' }),
  feedCase('feed answering 500 (404)', 'admin', { rssFeed: '{{stubOrigin}}/podcasts/error.xml' }),
  feedCase('feed that is not RSS (404)', 'admin', { rssFeed: '{{stubOrigin}}/podcasts/not-rss.xml' }),
  // Without the whitelist the stub's 127.0.0.1 is refused by the SSRF filter: no request leaves, 404
  post('feed from a loopback address without whitelist (404)', '/api/podcasts/feed', 'admin', { rssFeed: '{{stubOrigin}}/podcasts/feed.xml' }),
  post('feed as user (403)', '/api/podcasts/feed', 'user', { rssFeed: 'https://example.com/feed.xml' }),
  post('feed as guest (403)', '/api/podcasts/feed', 'guest', { rssFeed: 'https://example.com/feed.xml' }),
  post('feed as anon (401)', '/api/podcasts/feed', 'anon', { rssFeed: 'https://example.com/feed.xml' }),
  post('feed without rssFeed (400)', '/api/podcasts/feed', 'admin', {}),
  post('feed with an invalid URL (400)', '/api/podcasts/feed', 'admin', { rssFeed: 'not a url' }),
  post('feed with a non-string rssFeed (400)', '/api/podcasts/feed', 'root', { rssFeed: 5 }),

  // --- POST /podcasts/opml/parse ---
  post('opml parse as admin', '/api/podcasts/opml/parse', 'admin', { opmlText: OPML_TEXT }),
  post('opml parse of text without outlines', '/api/podcasts/opml/parse', 'root', { opmlText: 'plain text' }),
  post('opml parse of a number', '/api/podcasts/opml/parse', 'admin', { opmlText: 123 }),
  post('opml parse without text (400)', '/api/podcasts/opml/parse', 'admin', {}),
  post('opml parse of empty text (400)', '/api/podcasts/opml/parse', 'admin', { opmlText: '' }),
  post('opml parse as user (403)', '/api/podcasts/opml/parse', 'user', { opmlText: OPML_TEXT }),

  // --- POST /podcasts/opml/create: the checks; the admin success needs Plan 3's podcast manager (pending/plan3/podcasts.ts) ---
  post('opml create as user (403)', '/api/podcasts/opml/create', 'user', { feeds: ['https://example.com/a.xml'], libraryId: podcastsLibrary, folderId: podcastsFolder }),
  post('opml create without feeds (400)', '/api/podcasts/opml/create', 'admin', { libraryId: podcastsLibrary, folderId: podcastsFolder }),
  post('opml create with empty feeds (400)', '/api/podcasts/opml/create', 'admin', { feeds: [], libraryId: podcastsLibrary, folderId: podcastsFolder }),
  post('opml create with an invalid feed URL (400)', '/api/podcasts/opml/create', 'admin', { feeds: ['https://example.com/a.xml', 'nope'], libraryId: podcastsLibrary, folderId: podcastsFolder }),
  post('opml create without folder (400)', '/api/podcasts/opml/create', 'admin', { feeds: ['https://example.com/a.xml'], libraryId: podcastsLibrary }),
  post('opml create without library (400)', '/api/podcasts/opml/create', 'admin', { feeds: ['https://example.com/a.xml'], folderId: podcastsFolder }),
  post('opml create with an unknown folder (404)', '/api/podcasts/opml/create', 'admin', { feeds: ['https://example.com/a.xml'], libraryId: podcastsLibrary, folderId: unknown }),
  post("opml create with another library's folder (404)", '/api/podcasts/opml/create', 'admin', { feeds: ['https://example.com/a.xml'], libraryId: podcastsLibrary, folderId: booksFolder }),
  // An array libraryId is compared with `!==` (404); an array, object or boolean folderId goes to `findByPk`, which throws and stops legacy (P2-R26, unit-pinned)
  post('opml create with an array libraryId (404)', '/api/podcasts/opml/create', 'admin', { feeds: ['https://example.com/a.xml'], libraryId: [podcastsLibrary], folderId: podcastsFolder }),

  // --- POST /podcasts: checks in legacy order (none of these writes) ---
  post('create as user (403)', '/api/podcasts', 'user', { media: { metadata: {} } }),
  post('create without media (400)', '/api/podcasts', 'admin', {}),
  post('create without media.metadata (400)', '/api/podcasts', 'admin', { media: {} }),
  post('create with an invalid cron (400)', '/api/podcasts', 'admin', { media: { metadata: {}, autoDownloadSchedule: 'not a cron' } }),
  post('create in an unknown library (404)', '/api/podcasts', 'admin', { media: { metadata: {} }, libraryId: unknown, folderId: podcastsFolder }),
  post('create in an unknown folder (404)', '/api/podcasts', 'admin', { media: { metadata: {} }, libraryId: podcastsLibrary, folderId: booksFolder }),
  // An array folderId is compared with `===` (404); an array, object or boolean libraryId goes to `findByPk`, which throws and stops legacy (P2-R26, unit-pinned)
  post('create with an array folderId (404)', '/api/podcasts', 'admin', { media: { metadata: {} }, libraryId: podcastsLibrary, folderId: [podcastsFolder] }),
  post('create without path (400)', '/api/podcasts', 'admin', { media: { metadata: {} }, libraryId: podcastsLibrary, folderId: podcastsFolder }),
  post('create with a blank path (400)', '/api/podcasts', 'admin', { media: { metadata: {} }, libraryId: podcastsLibrary, folderId: podcastsFolder, path: '  ' }),
  post('create with a path outside the folder (400)', '/api/podcasts', 'admin', { media: { metadata: {} }, libraryId: podcastsLibrary, folderId: podcastsFolder, path: '{{media}}/books/Sneaky' }),
  post('create with a path climbing out of the folder (400)', '/api/podcasts', 'admin', { media: { metadata: {} }, libraryId: podcastsLibrary, folderId: podcastsFolder, path: '{{media}}/podcasts/../books/Sneaky' }),
  post('create at an existing item path (400)', '/api/podcasts', 'admin', { media: { metadata: {} }, libraryId: podcastsLibrary, folderId: podcastsFolder, path: '{{media}}/podcasts/Fixture Podcast' }),

  // --- POST /podcasts that writes, then the library's OPML on the same pair (podcasts in insertion order, compared byte for byte) ---
  create(
    'create an explicit podcast',
    {
      libraryId: podcastsLibrary,
      folderId: podcastsFolder,
      path: '{{media}}/podcasts/The Explicit Show',
      media: {
        metadata: {
          title: 'The Explicit Show',
          author: 'Some Author',
          description: '<p>Hello <script>x()</script><b>world</b></p>',
          releaseDate: '2024-01-01',
          feedUrl: 'https://example.com/explicit.xml?a=1&b=2',
          imageUrl: 'not-http-so-no-cover',
          itunesPageUrl: 'https://example.com/page',
          itunesId: 123,
          itunesArtistId: '456',
          language: 'en',
          type: 'episodic',
          explicit: true,
          genres: ['Fiction', 'Comedy']
        },
        tags: ['news'],
        autoDownloadEpisodes: true,
        autoDownloadSchedule: '0 * * * *'
      }
    },
    [...createdResponse, ...createdRows(4, 1)]
  ),
  // The explicit podcast: `admin` and `user` (explicit content allowed) see it; `guest` and `tagged` do not.
  ...(['admin', 'user', 'guest', 'tagged'] as const).map((as) => opmlAfterCreates(as, 'the explicit podcast')),
  create(
    'create a tagged podcast in a nested folder',
    {
      libraryId: podcastsLibrary,
      folderId: podcastsFolder,
      path: '{{media}}/podcasts/Nested/A <Tagged> & "Quoted" Show',
      media: {
        metadata: { title: 'A <Tagged> & "Quoted" Show', feedUrl: 'https://example.com/tagged.xml', description: 'Plain', genres: ['ok', ''], language: 7 },
        tags: ['adult'],
        autoDownloadSchedule: ''
      }
    },
    [...createdResponse, ...createdRows(5, 2), ...createdRows(4, 1)]
  ),
  create('create a podcast without metadata values', { libraryId: podcastsLibrary, folderId: podcastsFolder, path: '{{media}}/podcasts/Bare', media: { metadata: {}, tags: 'x' } }, [...createdResponse, ...createdRows(6, 3), ...createdRows(5, 2), ...createdRows(4, 1)]),
  create('create the same path again (400)', { libraryId: podcastsLibrary, folderId: podcastsFolder, path: '{{media}}/podcasts/Bare', media: { metadata: {} } }, [...createdRows(6, 3), ...createdRows(5, 2), ...createdRows(4, 1)]),
  // Now also the `adult`-tagged one (not explicit): `admin` sees both outlines in insertion order, `guest` only the tagged one,
  // `tagged` still nothing; `restricted` has no podcast library.
  ...(['admin', 'guest', 'tagged', 'restricted'] as const).map((as) => opmlAfterCreates(as, 'all creates')),

  // --- GET /libraries/:id/opml on the fixture: its only podcast has no feed URL, so every allowed actor gets an empty body ---
  ...actors.map((as): ContractCase => ({ name: `podcasts: opml of the podcast library as ${as}`, method: 'GET', path: `/api/libraries/${podcastsLibrary}/opml`, as })),
  { name: 'podcasts: opml of the book library as admin', method: 'GET', path: `/api/libraries/${booksLibrary}/opml`, as: 'admin' },
  { name: 'podcasts: opml of the book library as restricted', method: 'GET', path: `/api/libraries/${booksLibrary}/opml`, as: 'restricted' },
  { name: 'podcasts: opml of an unknown library as user (404)', method: 'GET', path: `/api/libraries/${unknown}/opml`, as: 'user' },
  { name: 'podcasts: opml with a bad limit (400)', method: 'GET', path: `/api/libraries/${podcastsLibrary}/opml?limit=-1`, as: 'admin' },
  // A plain-link download (Plan 4 Task 4, P4-R20): legacy's `?token=` on /api, documented legacy-compat exception
  { name: 'podcasts: opml with ?token= as admin', method: 'GET', path: `/api/libraries/${podcastsLibrary}/opml?token={{accessToken}}`, as: 'admin', headers: { authorization: 'Basic ignored' } }
]

// POST /podcasts with a cover URL, on its own fresh pair: A2's `uploadCoverFromUrl` downloads it, forced into the podcast folder
// (legacy `CoverManager.downloadCoverFromUrlNew(url, id, path, true)`), whatever `storeCoverWithItem` says.
cases.push({
  ...post('create with a cover URL from the stub', '/api/podcasts', 'admin', {
    libraryId: podcastsLibrary,
    folderId: podcastsFolder,
    path: '{{media}}/podcasts/Covered',
    media: { metadata: { title: 'Covered', imageUrl: '{{stubOrigin}}/podcasts/cover.jpg' } }
  }),
  env: whitelist,
  mutates: true,
  dbTables,
  files: ['<MEDIA>/podcasts/Covered/cover.jpg'],
  // the cover file's inode and times are each server's own write
  allow: [...createdResponse, ...['ino', 'addedAt', 'updatedAt', 'metadata/mtimeMs', 'metadata/ctimeMs', 'metadata/birthtimeMs'].map((key) => `/libraryFiles/0/${key}`), ...createdRows(4, 1), '/libraryItems/4/libraryFiles']
})
