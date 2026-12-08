import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { Actor, ContractCase } from '../src/types'

// Library ids come from the committed fixture so a rebuilt fixture keeps the cases valid.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const idOf = (mediaType: string) => db.query<{ id: string }, [string]>('SELECT id FROM libraries WHERE mediaType = ?').get(mediaType)!.id
const books = idOf('book') // the `restricted` user's only library
const podcasts = idOf('podcast')
db.close()

const unknown = '00000000-0000-4000-8000-000000000000'
const actors: Actor[] = ['root', 'admin', 'user', 'restricted', 'guest', 'tagged', 'apikey', 'anon']

export const cases: ContractCase[] = [
  ...actors.map((as): ContractCase => ({ name: `libraries: list as ${as}`, method: 'GET', path: '/api/libraries', as })),
  { name: 'libraries: get accessible as user', method: 'GET', path: `/api/libraries/${books}`, as: 'user' },
  { name: 'libraries: get accessible as restricted', method: 'GET', path: `/api/libraries/${books}`, as: 'restricted' },
  { name: 'libraries: get podcast library as admin', method: 'GET', path: `/api/libraries/${podcasts}`, as: 'admin' },
  { name: 'libraries: get inaccessible as restricted (403)', method: 'GET', path: `/api/libraries/${podcasts}`, as: 'restricted' },
  { name: 'libraries: get unknown as user (404)', method: 'GET', path: `/api/libraries/${unknown}`, as: 'user' },
  // A restricted user cannot tell a missing id from a forbidden one: 403 before the lookup.
  { name: 'libraries: get unknown as restricted (403)', method: 'GET', path: `/api/libraries/${unknown}`, as: 'restricted' },
  { name: 'libraries: get as anon (401)', method: 'GET', path: `/api/libraries/${books}`, as: 'anon' },
  { name: 'libraries: get, limit not a positive integer (400)', method: 'GET', path: `/api/libraries/${books}?limit=-1`, as: 'user' },
  { name: 'libraries: get, page not an integer (400)', method: 'GET', path: `/api/libraries/${books}?page=1.5`, as: 'user' },
  { name: 'libraries: get, non-numeric limit passes (coerced to 0)', method: 'GET', path: `/api/libraries/${books}?limit=abc`, as: 'user' },
  { name: 'libraries: OPTIONS list as anon (auth answers first)', method: 'OPTIONS', path: '/api/libraries', as: 'anon' }
]
