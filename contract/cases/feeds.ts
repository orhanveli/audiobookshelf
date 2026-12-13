import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { Actor, ContractCase } from '../src/types'

// Ids come from the committed fixture so a rebuilt fixture keeps the cases valid.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const one = (query: string, ...params: string[]) => db.query<{ id: string }, string[]>(query).get(...params)!.id
const itemTitled = (title: string) => one('SELECT li.id FROM libraryItems li JOIN books b ON b.id = li.mediaId WHERE b.title = ?', title)
const book1 = itemTitled('Book 1')
const ebook = itemTitled('Ebook Only') // no audio
const podcast = one("SELECT id FROM libraryItems WHERE mediaType = 'podcast'")
const fixtureCollection = one('SELECT id FROM collections WHERE name = ?', 'Fixture Collection') // Book 1, Book Solo
const emptyCollection = one('SELECT id FROM collections WHERE name = ?', 'Empty Collection')
const seriesA = one('SELECT id FROM series WHERE name = ?', 'Series A') // Book 1
const fixtureFeed = one('SELECT id FROM feeds WHERE slug = ?', 'fixture-feed') // Book 1's
db.close()

const unknown = '00000000-0000-4000-8000-000000000000'
const actors: Actor[] = ['root', 'admin', 'user', 'restricted', 'guest', 'tagged', 'apikey', 'anon']
const body = (slug: string, extra: object = {}) => ({ serverAddress: 'http://localhost:3333', slug, ...extra })

// Writes share one server pair and run in order (pairGroup). An opened feed has a random id and the open time on each server; its
// episodes have random ids, which their enclosure URL carries. The fixture's own rows (feeds 0, feedEpisodes 0-1) stay compared.
const dbTables = ['feeds', 'feedEpisodes']
const openedRows = (from: { feeds: number; episodes: number }) => [
  ...Array.from({ length: 8 }, (_, i) => ['id', 'createdAt', 'updatedAt'].map((col) => `/feeds/${from.feeds + i}/${col}`)).flat(),
  ...Array.from({ length: 16 }, (_, i) => ['id', 'enclosureURL', 'createdAt', 'updatedAt', 'feedId'].map((col) => `/feedEpisodes/${from.episodes + i}/${col}`)).flat()
]
const stamps = openedRows({ feeds: 1, episodes: 2 })
const write = (name: string, urlPath: string, as: Actor, reqBody?: unknown, allow: string[] = []): ContractCase => ({
  name: `feeds: ${name}`,
  method: 'POST',
  path: urlPath,
  as,
  ...(reqBody === undefined ? {} : { body: reqBody }),
  mutates: true,
  pairGroup: 'feeds',
  dbTables,
  allow: [...stamps, ...allow]
})
// The response of an open: the new feed's id.
const opened = ['/feed/id']
// GET /api/feeds after the opens: feeds 1-4 are the opened ones, with random ids, times and episode ids.
const listStamps = [1, 2, 3, 4].flatMap((i) => [
  `/feeds/${i}/id`,
  `/feeds/${i}/createdAt`,
  `/feeds/${i}/updatedAt`,
  `/minified/${i}/id`,
  ...[0, 1, 2].flatMap((j) => [`/feeds/${i}/episodes/${j}/id`, `/feeds/${i}/episodes/${j}/enclosure/url`])
])

export const cases: ContractCase[] = [
  // GET /api/feeds: admins and root only.
  ...actors.map((as): ContractCase => ({ name: `feeds: list as ${as}`, method: 'GET', path: '/api/feeds', as })),

  // POST /api/feeds/item/:itemId/open
  write('open item as user (403)', `/api/feeds/item/${book1}/open`, 'user', body('nope')),
  write('open unknown item (404)', `/api/feeds/item/${unknown}/open`, 'admin', body('nope')),
  write('open item without a slug (400)', `/api/feeds/item/${book1}/open`, 'admin', { serverAddress: 'http://localhost:3333' }),
  write('open item with a non-string serverAddress (400)', `/api/feeds/item/${book1}/open`, 'admin', { serverAddress: 5, slug: 'nope' }),
  write('open item without audio (400)', `/api/feeds/item/${ebook}/open`, 'admin', body('nope')),
  write('open item with a slug in use (400)', `/api/feeds/item/${book1}/open`, 'admin', body('fixture-feed')),
  write('open item (feed options)', `/api/feeds/item/${book1}/open`, 'admin', body('book-feed', { metadataDetails: { preventIndexing: false, ownerName: 'Owner', ownerEmail: 'owner@example.com' } }), opened),
  write('open podcast item', `/api/feeds/item/${podcast}/open`, 'root', body('podcast-feed', { metadataDetails: { ownerName: 5 } }), opened),

  // POST /api/feeds/collection/:collectionId/open
  write('open collection as guest (403)', `/api/feeds/collection/${fixtureCollection}/open`, 'guest', body('nope')),
  write('open collection with a bad body (400)', `/api/feeds/collection/${unknown}/open`, 'admin', { slug: 'nope' }),
  write('open collection with a slug in use (400, before the lookup)', `/api/feeds/collection/${unknown}/open`, 'admin', body('book-feed')),
  write('open unknown collection (404)', `/api/feeds/collection/${unknown}/open`, 'admin', body('nope')),
  write('open collection without books (400)', `/api/feeds/collection/${emptyCollection}/open`, 'admin', body('nope')),
  write('open collection', `/api/feeds/collection/${fixtureCollection}/open`, 'admin', body('collection-feed'), opened),

  // POST /api/feeds/series/:seriesId/open
  write('open series as user (403)', `/api/feeds/series/${seriesA}/open`, 'user', body('nope')),
  write('open series with a bad body (400)', `/api/feeds/series/${unknown}/open`, 'admin', { serverAddress: 'http://localhost:3333', slug: 5 }),
  write('open unknown series (404)', `/api/feeds/series/${unknown}/open`, 'admin', body('nope')),
  write('open series with a slug in use (400)', `/api/feeds/series/${seriesA}/open`, 'admin', body('collection-feed')),
  write('open series', `/api/feeds/series/${seriesA}/open`, 'admin', body('series-feed'), opened),

  { name: 'feeds: list after the opens', method: 'GET', path: '/api/feeds', as: 'admin', pairGroup: 'feeds', mutates: true, dbTables, allow: [...stamps, ...listStamps] },

  // POST /api/feeds/:id/close
  write('close as user (403)', `/api/feeds/${fixtureFeed}/close`, 'user'),
  write('close unknown (404)', `/api/feeds/${unknown}/close`, 'admin'),
  // Every row shifts once the fixture feed is gone.
  write('close', `/api/feeds/${fixtureFeed}/close`, 'admin', undefined, openedRows({ feeds: 0, episodes: 0 })),
]
