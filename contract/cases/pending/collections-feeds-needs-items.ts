import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../../src/types'

// Parity case from the A5.3 brief that needs A2's `PATCH /api/items/:id/media` in its setup. Move it into contract/cases/feed.ts
// once A2 is merged. Until then `feed: collection feed rebuilt after the collection changed` covers a rebuild with changed content.
const db = new Database(path.resolve(import.meta.dir, '../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const fixtureFeedItem = db.query<{ entityId: string }, []>("SELECT entityId FROM feeds WHERE slug = 'fixture-feed'").get()!.entityId // Book 1
db.close()

export const cases: ContractCase[] = [
  {
    name: 'feed: fixture feed XML after its book changed (rebuilt)',
    method: 'GET',
    path: '/feed/fixture-feed',
    as: 'anon',
    setup: [{ method: 'PATCH', path: `/api/items/${fixtureFeedItem}/media`, as: 'root', body: { metadata: { title: 'Changed <b>&</b> title' } } }],
    mutates: true,
    dbTables: ['feeds', 'feedEpisodes'],
    // Legacy writes the request time into <lastBuildDate>; the cover link's `?ts=` is the PATCH time on each server.
    bodyMasks: ['<lastBuildDate>[^<]*</lastBuildDate>', '\\?ts=[0-9]+'],
    // The fixture feed: rebuild time, and entityUpdatedAt is the book's update time.
    allow: ['/feeds/0/updatedAt', '/feeds/0/entityUpdatedAt']
  }
]
