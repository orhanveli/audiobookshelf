import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../src/types'

const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const solo = db.query<{ id: string }, []>("SELECT id FROM libraryItems WHERE title = 'Book Solo'").get()!.id
db.close()

// Each purge runs after a cover GET wrote a cache file (`setup`); `files` checks it is gone (purge) or kept (403).
const warm = [{ method: 'GET' as const, path: `/api/items/${solo}/cover?width=90&format=jpeg`, as: 'anon' as const }]
const cached = `<METADATA>/cache/covers/${solo}_90.jpeg`

export const cases: ContractCase[] = [
  { name: 'cache: purge as admin', method: 'POST', path: '/api/cache/purge', as: 'admin', setup: warm, mutates: true, files: [cached] },
  { name: 'cache: purge as user (403)', method: 'POST', path: '/api/cache/purge', as: 'user', setup: warm, mutates: true, files: [cached] },
  { name: 'cache: purge as anon (401)', method: 'POST', path: '/api/cache/purge', as: 'anon' },
  { name: 'cache: purge items as root', method: 'POST', path: '/api/cache/items/purge', as: 'root', setup: warm, mutates: true, files: [cached] },
  { name: 'cache: purge items as guest (403)', method: 'POST', path: '/api/cache/items/purge', as: 'guest' }
]
