// Plan 3 scanner (SC2): starting a library scan. It runs after the answer: its events and rows are in contract/sockets/scanner.ts.
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../src/types'

const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const books = db.query<{ id: string }, []>("SELECT id FROM libraries WHERE mediaType = 'book'").get()!.id
db.close()

export const cases: ContractCase[] = [
  { name: 'libraries: scan as admin', method: 'POST', path: `/api/libraries/${books}/scan`, as: 'admin', mutates: true },
  { name: 'libraries: scan as root, force', method: 'POST', path: `/api/libraries/${books}/scan?force=1`, as: 'root', mutates: true }
]
