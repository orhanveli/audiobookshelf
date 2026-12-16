import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase, ContractRequest } from '../src/types'

// Ids come from the committed fixture so a rebuilt fixture keeps the cases valid.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const one = (query: string, ...params: string[]) => db.query<{ id: string }, string[]>(query).get(...params)!.id
const podcast = one("SELECT id FROM libraryItems WHERE mediaType = 'podcast'")
const fixtureCollection = one('SELECT id FROM collections WHERE name = ?', 'Fixture Collection') // Book 1, Book Solo (with a cover)
const seriesA = one('SELECT id FROM series WHERE name = ?', 'Series A')
const episode1 = one('SELECT id FROM feedEpisodes WHERE title = ?', 'Book 1 Part 1') // fixture-feed's, 01.mp3
const fixtureFeedItem = db.query<{ entityId: string }, []>("SELECT entityId FROM feeds WHERE slug = 'fixture-feed'").get()!.entityId // Book 1
db.close()

// Legacy writes the request time into <lastBuildDate>.
const lastBuildDate = '<lastBuildDate>[^<]*</lastBuildDate>'
// A feed opened by a case's setup: its episodes have random ids on each server, which the item URLs carry; the cover link
// carries the open time (`?ts=`, entityUpdatedAt is the latest of the books' and the collection's times, the same on both).
const episodeIds = '/item/[0-9a-f-]{36}/'
const open = (kind: 'item' | 'collection' | 'series', id: string, slug: string): ContractRequest => ({ method: 'POST', path: `/api/feeds/${kind}/${id}/open`, as: 'root', body: { serverAddress: 'http://localhost:3333', slug } })
const feed = (name: string, urlPath: string, extra: Partial<ContractCase> = {}): ContractCase => ({ name: `feed: ${name}`, method: 'GET', path: urlPath, as: 'anon', ...extra })
// The fixture feed's item was updated after the feed was built, so every GET of its XML rebuilds it (a write): the feed's
// `updatedAt` is the rebuild time on each server. Its episodes keep their ids (same files).
const rebuilds: Partial<ContractCase> = { mutates: true, pairGroup: 'feed-rebuild', dbTables: ['feeds', 'feedEpisodes'], allow: ['/feeds/0/updatedAt'], bodyMasks: [lastBuildDate] }

export const cases: ContractCase[] = [
  // GET /feed/:slug (public)
  feed('fixture feed XML (rebuilt: the item changed after the feed was built)', '/feed/fixture-feed', rebuilds),
  feed('fixture feed XML behind an https proxy with another host', '/feed/fixture-feed', { ...rebuilds, headers: { 'x-forwarded-proto': 'https', host: 'abs.example' } }),
  feed('fixture feed XML with a trailing slash', '/feed/fixture-feed/', rebuilds),
  feed('fixture feed XML, HEAD', '/feed/fixture-feed', { ...rebuilds, method: 'HEAD' }),
  feed('unknown slug (404)', '/feed/nope'),
  feed('slug with a NUL (400)', '/feed/fix%00ture'),
  feed('slug with a malformed escape (400)', '/feed/fix%E0ture'),
  feed('item feed XML (podcast)', '/feed/podcast-feed', { setup: [open('item', podcast, 'podcast-feed')], bodyMasks: [lastBuildDate, episodeIds] }),
  feed('collection feed XML', '/feed/collection-feed', { setup: [open('collection', fixtureCollection, 'collection-feed')], bodyMasks: [lastBuildDate, episodeIds] }),
  feed('series feed XML', '/feed/series-feed', { setup: [open('series', seriesA, 'series-feed')], bodyMasks: [lastBuildDate, episodeIds] }),
  // The collection changed after its feed was opened: the GET rebuilds the feed with the new name and description.
  feed('collection feed rebuilt after the collection changed', '/feed/collection-feed', {
    setup: [
      open('collection', fixtureCollection, 'collection-feed'),
      { method: 'PATCH', path: `/api/collections/${fixtureCollection}`, as: 'root', body: { name: 'Renamed <b>&</b>', description: 'New ]]> description & "more"' } }
    ],
    // The cover link's `?ts=` is that update time on each server.
    bodyMasks: [lastBuildDate, episodeIds, '\\?ts=[0-9]+'],
    mutates: true,
    dbTables: ['feeds', 'feedEpisodes'],
    // The feed opened by the setup (random ids, open and rebuild times) and its episodes; entityUpdatedAt is the collection's update time.
    allow: [
      ...['id', 'entityUpdatedAt', 'imageURL', 'createdAt', 'updatedAt'].map((col) => `/feeds/1/${col}`),
      ...[2, 3, 4].flatMap((i) => ['id', 'enclosureURL', 'createdAt', 'updatedAt', 'feedId'].map((col) => `/feedEpisodes/${i}/${col}`))
    ]
  }),

  // GET /feed/:slug/cover*
  feed('fixture feed cover (none, 404)', '/feed/fixture-feed/cover'),
  feed('fixture feed cover.jpg (none, 404)', '/feed/fixture-feed/cover.jpg'),
  feed('unknown feed cover (404)', '/feed/nope/cover.jpg'),
  feed('cover slug with a NUL (400)', '/feed/fix%00ture/cover'),
  feed('collection feed cover', '/feed/collection-feed/cover.jpg?ts=1', { setup: [open('collection', fixtureCollection, 'collection-feed')] }),
  feed('collection feed cover with any suffix', '/feed/collection-feed/coverart', { setup: [open('collection', fixtureCollection, 'collection-feed')] }),

  // The fixture feed's book changed through A2's `PATCH /api/items/:id/media`: the GET rebuilds the feed with the new title.
  feed('fixture feed XML after its book changed (rebuilt)', '/feed/fixture-feed', {
    setup: [{ method: 'PATCH', path: `/api/items/${fixtureFeedItem}/media`, as: 'root', body: { metadata: { title: 'Changed <b>&</b> title' } } }],
    mutates: true,
    pairGroup: 'feed-rebuild',
    dbTables: ['feeds', 'feedEpisodes'],
    // Legacy writes the request time into <lastBuildDate>; the cover link's `?ts=` is the PATCH time on each server.
    bodyMasks: [lastBuildDate, '\\?ts=[0-9]+'],
    // Rebuild time, and entityUpdatedAt is the book's update time.
    allow: ['/feeds/0/updatedAt', '/feeds/0/entityUpdatedAt']
  }),

  // GET /feed/:slug/item/:episodeId/*
  feed('episode audio', `/feed/fixture-feed/item/${episode1}/media.mp3`),
  feed('episode audio, HEAD', `/feed/fixture-feed/item/${episode1}/media.mp3`, { method: 'HEAD' }),
  feed('episode audio, any file name', `/feed/fixture-feed/item/${episode1}/anything`),
  feed('episode audio, range', `/feed/fixture-feed/item/${episode1}/media.mp3`, { headers: { range: 'bytes=0-99' } }),
  feed('episode audio, open range', `/feed/fixture-feed/item/${episode1}/media.mp3`, { headers: { range: 'bytes=9000-' } }),
  feed('episode audio, unsatisfiable range (416)', `/feed/fixture-feed/item/${episode1}/media.mp3`, { headers: { range: 'bytes=99999-' } }),
  // Express's `/*` needs a `/` after the episode id: without one no route matches (the server's 404).
  feed('episode path without a file segment (404)', `/feed/fixture-feed/item/${episode1}`),
  feed('episode path with an empty file segment', `/feed/fixture-feed/item/${episode1}/`),
  feed('episode audio, unknown episode (404)', '/feed/fixture-feed/item/nope/media.mp3'),
  feed('episode audio, unknown feed (404)', `/feed/nope/item/${episode1}/media.mp3`),
  feed('episode audio, slug with a NUL (400)', `/feed/fix%00ture/item/${episode1}/media.mp3`)
]
