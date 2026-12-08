import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { Actor, ContractCase } from '../src/types'

// Item and episode ids come from the committed fixture so a rebuilt fixture keeps the cases valid.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const itemId = (title: string) => db.query<{ id: string }, [string]>('SELECT id FROM libraryItems WHERE title = ?').get(title)!.id
const episodeId = (title: string) => db.query<{ id: string }, [string]>('SELECT id FROM podcastEpisodes WHERE title = ?').get(title)!.id
// Book 1: tag `adult` (hidden from `tagged`), open share and RSS feed, `user` progress. Book Solo: explicit. Ebook Only: visible to all.
// Fixture Podcast: in the library `restricted` cannot access, `user` progress on Episode One.
const items = { 'Book 1': itemId('Book 1'), 'Book Solo': itemId('Book Solo'), 'Ebook Only': itemId('Ebook Only'), podcast: itemId('Fixture Podcast') }
const episodeOne = episodeId('Episode One')
const episodeTwo = episodeId('Episode Two')
db.close()

const unknown = '00000000-0000-4000-8000-000000000000'
const actors: Actor[] = ['root', 'user', 'restricted', 'guest', 'tagged', 'apikey', 'anon']
const allIncludes = 'include=progress,rssfeed,share,downloads'
const entries = Object.entries(items)

export const cases: ContractCase[] = [
  ...entries.flatMap(([title, id]) =>
    actors.flatMap((as): ContractCase[] => [
      { name: `items: get ${title} as ${as}`, method: 'GET', path: `/api/items/${id}`, as },
      { name: `items: get ${title} expanded with every include as ${as}`, method: 'GET', path: `/api/items/${id}?expanded=1&${allIncludes}`, as }
    ])
  ),
  // `share` is admin-only: the admin sees Book 1's open share, `user` does not.
  { name: 'items: get Book 1 expanded with share as admin', method: 'GET', path: `/api/items/${items['Book 1']}?expanded=1&include=share`, as: 'admin' },
  { name: 'items: get Book 1 expanded with share as user', method: 'GET', path: `/api/items/${items['Book 1']}?expanded=1&include=share`, as: 'user' },
  { name: 'items: get Book 1 expanded without include as user', method: 'GET', path: `/api/items/${items['Book 1']}?expanded=1`, as: 'user' },
  { name: 'items: get Book 1 include without expanded as user (ignored)', method: 'GET', path: `/api/items/${items['Book 1']}?${allIncludes}`, as: 'user' },
  { name: 'items: get Book 1 expanded=true as user (not expanded)', method: 'GET', path: `/api/items/${items['Book 1']}?expanded=true&include=progress`, as: 'user' },
  { name: 'items: get Book 1 expanded=01 as user (loose == 1)', method: 'GET', path: `/api/items/${items['Book 1']}?expanded=01&include=progress`, as: 'user' },
  { name: 'items: get Book 1 expanded[]=1 as user (array == 1)', method: 'GET', path: `/api/items/${items['Book 1']}?expanded[]=1&include=rssfeed`, as: 'user' },
  { name: 'items: get podcast expanded with progress for episode one as user', method: 'GET', path: `/api/items/${items.podcast}?expanded=1&include=progress&episode=${episodeOne}`, as: 'user' },
  { name: 'items: get podcast expanded with progress for episode two as user (null)', method: 'GET', path: `/api/items/${items.podcast}?expanded=1&include=progress&episode=${episodeTwo}`, as: 'user' },
  // The legacy fixture never has a queued or running download, so this pins the empty queue only; test/items/read.test.ts covers both branches.
  { name: 'items: get podcast expanded with downloads as root (empty queue)', method: 'GET', path: `/api/items/${items.podcast}?expanded=1&include=downloads`, as: 'root' },
  { name: 'items: get unknown as user (404)', method: 'GET', path: `/api/items/${unknown}`, as: 'user' },
  { name: 'items: get unknown as anon (401)', method: 'GET', path: `/api/items/${unknown}`, as: 'anon' },

  { name: 'items: batch get all as user', method: 'POST', path: '/api/items/batch/get', as: 'user', body: { libraryItemIds: Object.values(items) } },
  { name: 'items: batch get all as root', method: 'POST', path: '/api/items/batch/get', as: 'root', body: { libraryItemIds: Object.values(items) } },
  { name: 'items: batch get all as tagged (403, Book 1 hidden)', method: 'POST', path: '/api/items/batch/get', as: 'tagged', body: { libraryItemIds: Object.values(items) } },
  { name: 'items: batch get visible as tagged', method: 'POST', path: '/api/items/batch/get', as: 'tagged', body: { libraryItemIds: [items['Ebook Only']] } },
  ...(['guest', 'apikey', 'restricted'] as const).map(
    (as): ContractCase => ({ name: `items: batch get visible as ${as}`, method: 'POST', path: '/api/items/batch/get', as, body: { libraryItemIds: [items['Ebook Only']] } })
  ),
  { name: 'items: batch get podcast as restricted (403)', method: 'POST', path: '/api/items/batch/get', as: 'restricted', body: { libraryItemIds: [items['Ebook Only'], items.podcast] } },
  { name: 'items: batch get unknown and duplicate ids as user', method: 'POST', path: '/api/items/batch/get', as: 'user', body: { libraryItemIds: [unknown, items['Ebook Only'], items['Ebook Only']] } },
  { name: 'items: batch get one id as a string as user', method: 'POST', path: '/api/items/batch/get', as: 'user', body: { libraryItemIds: items['Ebook Only'] } },
  { name: 'items: batch get number entries as user (match nothing)', method: 'POST', path: '/api/items/batch/get', as: 'user', body: { libraryItemIds: [1] } },
  { name: 'items: batch get a number as user (403, no length)', method: 'POST', path: '/api/items/batch/get', as: 'user', body: { libraryItemIds: 5 } },
  { name: 'items: batch get empty libraryItemIds as user (403, legacy quirk)', method: 'POST', path: '/api/items/batch/get', as: 'user', body: { libraryItemIds: [] } },
  { name: 'items: batch get without libraryItemIds as user (403)', method: 'POST', path: '/api/items/batch/get', as: 'user', body: {} },
  { name: 'items: batch get without a body as user (403)', method: 'POST', path: '/api/items/batch/get', as: 'user' },
  // The runner JSON-encodes the body, so this sends a JSON string: body-parser's strict mode rejects it.
  { name: 'items: batch get with a JSON string body as user (400)', method: 'POST', path: '/api/items/batch/get', as: 'user', body: 'libraryItemIds' },
  { name: 'items: batch get as anon (401)', method: 'POST', path: '/api/items/batch/get', as: 'anon', body: { libraryItemIds: Object.values(items) } }
]
