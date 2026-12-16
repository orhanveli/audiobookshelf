import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { Actor, ContractCase } from '../src/types'

// Ids come from the committed fixture so a rebuilt fixture keeps the cases valid.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const podcastItem = db.query<{ id: string }, []>("SELECT id FROM libraryItems WHERE mediaType = 'podcast'").get()!.id
const bookItem = db.query<{ id: string }, []>("SELECT id FROM libraryItems WHERE mediaType = 'book' ORDER BY rowid").get()!.id
const itemRow = db.query<{ n: number }, [string]>('SELECT COUNT(*) AS n FROM libraryItems WHERE rowid < (SELECT rowid FROM libraryItems WHERE id = ?)').get(podcastItem)!.n
db.close()

const unknown = '00000000-0000-4000-8000-000000000000'
const actors: Actor[] = ['root', 'admin', 'user', 'restricted', 'guest', 'tagged', 'apikey', 'anon']
const get = (name: string, urlPath: string, as: Actor): ContractCase => ({ name: `podcasts: ${name}`, method: 'GET', path: urlPath, as })
const post = (name: string, urlPath: string, as: Actor, body?: unknown): ContractCase => ({ name: `podcasts: ${name}`, method: 'POST', path: urlPath, as, ...(body === undefined ? {} : { body }) })

// Success paths elsewhere: download-episodes (Plan 3's queue) in pending/plan3/podcasts.ts.
export const cases: ContractCase[] = [
  // --- GET /podcasts/:id/checknew: the podcast middleware, admin only, then the feed URL (the fixture podcast has none: 400) ---
  ...actors.map((as) => get(`checknew without a feed URL as ${as}`, `/api/podcasts/${podcastItem}/checknew`, as)),
  get('checknew with a limit, without a feed URL', `/api/podcasts/${podcastItem}/checknew?limit=1`, 'admin'),
  get('checknew of a book item (500)', `/api/podcasts/${bookItem}/checknew`, 'admin'),
  get('checknew of an unknown item (404)', `/api/podcasts/${unknown}/checknew`, 'admin'),

  // --- GET /podcasts/:id/downloads: any user who may see the podcast; nothing is queued ---
  ...actors.map((as) => get(`downloads as ${as}`, `/api/podcasts/${podcastItem}/downloads`, as)),
  get('downloads of a book item (500)', `/api/podcasts/${bookItem}/downloads`, 'admin'),

  // --- GET /podcasts/:id/clear-queue: admin only; an empty queue is left alone (no log, no event) ---
  ...actors.map((as) => get(`clear queue as ${as}`, `/api/podcasts/${podcastItem}/clear-queue`, as)),
  get('clear queue of an unknown item (404)', `/api/podcasts/${unknown}/clear-queue`, 'root'),

  // --- POST /podcasts/:id/download-episodes: the middleware's update check, admin only, then a non-empty array ---
  ...actors.map((as) => post(`download episodes without episodes as ${as}`, `/api/podcasts/${podcastItem}/download-episodes`, as, [])),
  post('download episodes with an object body (400)', `/api/podcasts/${podcastItem}/download-episodes`, 'admin', { title: 'x' }),
  post('download episodes without a body (400)', `/api/podcasts/${podcastItem}/download-episodes`, 'root'),
  post('download episodes as user (403)', `/api/podcasts/${podcastItem}/download-episodes`, 'user', [{ title: 'x' }]),

  // --- POST /podcasts/:id/match-episodes: the checks before A7's matcher ---
  ...(['user', 'restricted', 'guest', 'tagged', 'anon'] as const).map((as) => post(`match episodes as ${as}`, `/api/podcasts/${podcastItem}/match-episodes`, as)),
  post('match episodes of a book item (500)', `/api/podcasts/${bookItem}/match-episodes`, 'admin'),
  post('match episodes of an unknown item (404)', `/api/podcasts/${unknown}/match-episodes`, 'admin')
]

// GET /podcasts/:id/checknew past the feed URL check: the setup points the podcast at the stub feed with A2's `PATCH /items/:id/media`.
// Legacy hands the new episodes to its download queue (not observable over HTTP; the port call is pinned in
// server/test/podcasts/check-new.test.ts) and writes `lastEpisodeCheck` and both `updatedAt`s at request time. The fixture podcast's
// episodes have no guid or enclosure URL, so every dated stub episode is new; the undated one never is. `local-feed.xml` keeps the
// enclosures on the stub, where they 404: legacy's queued downloads fail after the answer without writing to the DB, and the
// rewrite queues nothing until Plan 3, so the snapshot is the same whenever it is taken.
const checkNew = (name: string, query: string): ContractCase => ({
  ...get(`checknew ${name}`, `/api/podcasts/${podcastItem}/checknew${query}`, 'admin'),
  env: { SSRF_REQUEST_FILTER_WHITELIST: '127.0.0.1' },
  setup: [{ method: 'PATCH', path: `/api/items/${podcastItem}/media`, as: 'root', body: { metadata: { feedUrl: '{{stubOrigin}}/podcasts/local-feed.xml' } } }],
  mutates: true,
  dbTables: ['podcasts', 'libraryItems'],
  allow: ['/podcasts/0/lastEpisodeCheck', '/podcasts/0/updatedAt', `/libraryItems/${itemRow}/updatedAt`]
})
cases.push(checkNew('in the stub feed', ''), checkNew('with limit 1', '?limit=1'), checkNew('with an empty limit (no limit)', '?limit='), checkNew('with a non-numeric limit (3)', '?limit=x'))

// POST /podcasts/:id/match-episodes past its checks: A7's matcher against the stub feed (the feed URL is set with PATCH /items/:id/media).
// Not a case: a podcast without a feed URL whose episodes lack an enclosure URL stops legacy (`getPodcastFeed(null)` throws, porting/podcasts.md).
const matchEpisodes = (name: string, query: string): ContractCase => ({
  name: `podcasts: match episodes ${name}`,
  method: 'POST',
  path: `/api/podcasts/${podcastItem}/match-episodes${query}`,
  as: 'admin',
  env: { SSRF_REQUEST_FILTER_WHITELIST: '127.0.0.1' },
  setup: [{ method: 'PATCH', path: `/api/items/${podcastItem}/media`, as: 'root', body: { metadata: { feedUrl: '{{stubOrigin}}/podcasts/feed.xml' } } }],
  mutates: true,
  dbTables: ['podcastEpisodes', 'podcasts', 'libraryItems'],
  allow: ['/podcastEpisodes/0/updatedAt', '/podcastEpisodes/1/updatedAt', '/podcasts/0/updatedAt', `/libraryItems/${itemRow}/updatedAt`]
})
cases.push(matchEpisodes('against the stub feed', ''), matchEpisodes('against the stub feed with override', '?override=1'))
