// PENDING (A6.3): `POST /podcasts/:id/match-episodes` past its checks calls A7's `quickMatchPodcastEpisodes` (`deps.areas.metadata`,
// legacy `Scanner.quickMatchPodcastEpisodes`), not merged yet; the feed URL is set with A2's `PATCH /items/:id/media`. Move into
// contract/cases/podcasts-queue.ts when both are. Not a case: a podcast without a feed URL whose episodes lack an enclosure URL
// stops legacy (`getPodcastFeed(null)` throws, porting/podcasts.md).
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../../src/types'

const db = new Database(path.resolve(import.meta.dir, '../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const podcastItem = db.query<{ id: string }, []>("SELECT id FROM libraryItems WHERE mediaType = 'podcast'").get()!.id
db.close()

const match = (name: string, query: string): ContractCase => ({
  name: `podcasts: match episodes ${name}`,
  method: 'POST',
  path: `/api/podcasts/${podcastItem}/match-episodes${query}`,
  as: 'admin',
  env: { SSRF_REQUEST_FILTER_WHITELIST: '127.0.0.1' },
  setup: [{ method: 'PATCH', path: `/api/items/${podcastItem}/media`, as: 'root', body: { metadata: { feedUrl: '{{stubOrigin}}/podcasts/feed.xml' } } }],
  mutates: true,
  dbTables: ['podcastEpisodes', 'podcasts', 'libraryItems'],
  allow: ['/podcastEpisodes/0/updatedAt', '/podcastEpisodes/1/updatedAt', '/podcasts/0/updatedAt']
})

export const cases: ContractCase[] = [match('against the stub feed', ''), match('against the stub feed with override', '?override=1')]
