// PENDING on Plan 3: the success path of `POST /libraries/:id/scan` runs the real scanner (`LibraryScanPort`), which the no-op port does not have.
// The 403 and 404 paths are in libraries-writes.ts. Move to contract/cases/ when the scanner port lands.
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../../../src/types'

const db = new Database(path.resolve(import.meta.dir, '../../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const books = db.query<{ id: string }, []>("SELECT id FROM libraries WHERE mediaType = 'book'").get()!.id
db.close()

export const cases: ContractCase[] = [
  { name: 'libraries: scan as admin', method: 'POST', path: `/api/libraries/${books}/scan`, as: 'admin', mutates: true },
  { name: 'libraries: scan as root, force', method: 'POST', path: `/api/libraries/${books}/scan?force=1`, as: 'root', mutates: true }
]
