import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { Actor, ContractCase } from '../src/types'

// Ids come from the committed fixture so a rebuilt fixture keeps the cases valid.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const podcastItem = db.query<{ id: string }, []>("SELECT id FROM libraryItems WHERE mediaType = 'podcast'").get()!.id
const bookItem = db.query<{ id: string }, []>("SELECT id FROM libraryItems WHERE mediaType = 'book' ORDER BY rowid").get()!.id
db.close()

const unknown = '00000000-0000-4000-8000-000000000000'
const actors: Actor[] = ['root', 'admin', 'user', 'restricted', 'guest', 'tagged', 'apikey', 'anon']
const get = (name: string, urlPath: string, as: Actor): ContractCase => ({ name: `podcasts: ${name}`, method: 'GET', path: urlPath, as })
const post = (name: string, urlPath: string, as: Actor, body?: unknown): ContractCase => ({ name: `podcasts: ${name}`, method: 'POST', path: urlPath, as, ...(body === undefined ? {} : { body }) })

// Success paths elsewhere: checknew with a feed URL (needs A2 to set it) in pending/podcasts-needs-items.ts, match-episodes
// (A7's matcher) in pending/podcasts-needs-metadata.ts, download-episodes (Plan 3's queue) in pending/plan3/podcasts.ts.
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
