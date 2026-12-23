import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { Actor, ContractCase } from '../src/types'

// Ids come from the committed fixture so a rebuilt fixture keeps the cases valid.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const idOf = (mediaType: string) => db.query<{ id: string }, [string]>('SELECT id FROM libraries WHERE mediaType = ?').get(mediaType)!.id
const books = idOf('book')
const podcasts = idOf('podcast')
db.close()

const unknown = '00000000-0000-4000-8000-000000000000'
const actors: Actor[] = ['root', 'admin', 'user', 'restricted', 'guest', 'tagged', 'apikey', 'anon']
// Reason for every `loadedAt` allow: it is `Date.now()` when each server built the filter data.
const LOADED_AT_NESTED = ['/filterdata/loadedAt']
const LOADED_AT = ['/loadedAt']
// P2-R21: legacy leaks blocked items to these actors through book `/stats` (`largestItems`, `longestItems`) and, for `tagged`, search
// facets; the new server filters them (porting/libraries.md). Those cases differ from legacy by design, so they are in
// `pending/libraries-permission-fixes.ts` (never loaded) and the fixed behaviour is pinned in `test/libraries/filter-data.test.ts`.
const PERMISSION_FIXED: Actor[] = ['restricted', 'guest', 'tagged']
const q = (library: string, query: string, as: Actor): ContractCase => ({ name: `libraries: search ${library === books ? 'book' : 'podcast'} ${query} as ${as}`, method: 'GET', path: `/api/libraries/${library}/search?${query}`, as })

export const cases: ContractCase[] = [
  ...actors.flatMap((as): ContractCase[] => [
    { name: `libraries: list include=stats as ${as}`, method: 'GET', path: '/api/libraries?include=stats', as },
    { name: `libraries: get include=filterdata book as ${as}`, method: 'GET', path: `/api/libraries/${books}?include=filterdata`, as, allow: LOADED_AT_NESTED },
    { name: `libraries: get include=filterdata podcast as ${as}`, method: 'GET', path: `/api/libraries/${podcasts}?include=filterdata`, as, allow: LOADED_AT_NESTED },
    { name: `libraries: filterdata book as ${as}`, method: 'GET', path: `/api/libraries/${books}/filterdata`, as, allow: LOADED_AT },
    { name: `libraries: filterdata podcast as ${as}`, method: 'GET', path: `/api/libraries/${podcasts}/filterdata`, as, allow: LOADED_AT },
    ...(PERMISSION_FIXED.includes(as) ? [] : [{ name: `libraries: stats book as ${as}`, method: 'GET' as const, path: `/api/libraries/${books}/stats`, as }]),
    { name: `libraries: stats podcast as ${as}`, method: 'GET', path: `/api/libraries/${podcasts}/stats`, as }
  ]),
  { name: 'libraries: list include=a,stats,b as user', method: 'GET', path: '/api/libraries?include=a,stats,b', as: 'user' },
  { name: 'libraries: get include=filterdata,other as user', method: 'GET', path: `/api/libraries/${books}?include=other,filterdata`, as: 'user', allow: LOADED_AT_NESTED },
  { name: 'libraries: filterdata unknown library as user (404)', method: 'GET', path: `/api/libraries/${unknown}/filterdata`, as: 'user' },
  { name: 'libraries: stats unknown library as restricted (403)', method: 'GET', path: `/api/libraries/${unknown}/stats`, as: 'restricted' },
  { name: 'libraries: filterdata podcast library as restricted (403)', method: 'GET', path: `/api/libraries/${podcasts}/filterdata`, as: 'restricted' },
  { name: 'libraries: search unknown library as user (404)', method: 'GET', path: `/api/libraries/${unknown}/search?q=a`, as: 'user' },
  ...(actors).flatMap((as) => [q(books, 'q=book', as), q(podcasts, 'q=fixture', as)]),
  // No `%` or `_` here: legacy reads them as wildcards (upstream #5685, porting/libraries.md); pinned in `test/libraries/text-search.test.ts`.
  ...['q=Book%201', 'q=Author', 'q=Narrator', 'q=Series', 'q=adult', 'q=Fiction', 'q=Fixture%20Press', 'q=book&limit=1', 'q=%20book%20', 'q=B%C3%B6ok', 'q=Autho%CC%88r', 'q=zzz', 'q=book&limit=abc', 'q=book&limit=0'].map((query) => q(books, query, 'root')),
  ...['q=Fixture', 'q=episode', 'q=Fixture&limit=1', 'q=%C3%B6', 'q=zzz'].map((query) => q(podcasts, query, 'root')),
  q(books, 'q=Series', 'tagged'),
  { name: 'libraries: search missing q (400)', method: 'GET', path: `/api/libraries/${books}/search`, as: 'user' },
  { name: 'libraries: search empty q (400)', method: 'GET', path: `/api/libraries/${books}/search?q=`, as: 'user' },
  { name: 'libraries: search q array (400)', method: 'GET', path: `/api/libraries/${books}/search?q[]=a`, as: 'user' },
  { name: 'libraries: search blank q passes', method: 'GET', path: `/api/libraries/${books}/search?q=%20`, as: 'user' },
  { name: 'libraries: search inaccessible library as restricted (403)', method: 'GET', path: `/api/libraries/${podcasts}/search?q=a`, as: 'restricted' }
]
