// Never loaded (`cases/pending/` is not discovered): what stays is a recorded deviation (server/porting/libraries.md); the OPTIONS and `limit[]` cases moved to libraries-writes.ts.
// Move a case into a file under `contract/cases/` when its route exists / the deviation is closed.
import type { ContractCase } from '../../src/types'

export const librariesPending: ContractCase[] = [
  // Express routes ignore path case (no `caseSensitive`); Hono's do not. See server/porting/libraries.md (R22).
  { name: 'libraries: list, mixed-case path', method: 'GET', path: '/api/Libraries', as: 'user' }
]
