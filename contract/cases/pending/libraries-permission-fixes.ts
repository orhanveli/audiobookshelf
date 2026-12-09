// INTENDED DEVIATIONS, NOT PENDING PORTS (P2-R21, fixed legacy leak): never register these in cases/index.ts or move them to
// contract/cases/. Legacy leaks items a user may not access through the stats item lists and the search facets/authors; the new
// server filters them (server/porting/libraries.md), so these cases differ from legacy by design and would always fail the parity run.
// The fixed behaviour is pinned in server/test/libraries/filter-data.test.ts.
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../../src/types'

const db = new Database(path.resolve(import.meta.dir, '../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const book = db.query<{ id: string }, []>("SELECT id FROM libraries WHERE mediaType = 'book'").get()!.id
db.close()

export const cases: ContractCase[] = [
  ...(['restricted', 'guest', 'tagged'] as const).map((as): ContractCase => ({ name: `libraries: stats book as ${as}`, method: 'GET', path: `/api/libraries/${book}/stats`, as })),
  ...(['restricted', 'guest', 'tagged'] as const).map((as): ContractCase => ({ name: `libraries: narrators book as ${as}`, method: 'GET', path: `/api/libraries/${book}/narrators`, as })), // P2-R25
  { name: 'libraries: search book q=Author as tagged', method: 'GET', path: `/api/libraries/${book}/search?q=Author`, as: 'tagged' },
  { name: 'libraries: search book q=Fiction as tagged', method: 'GET', path: `/api/libraries/${book}/search?q=Fiction`, as: 'tagged' }
]
