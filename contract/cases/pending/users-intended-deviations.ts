// Never loaded (`cases/pending/` is not discovered): intended deviations of the users routes (server/porting/users-auth.md).
// Each differs from legacy on purpose; the fixed behaviour is pinned by `server/test/users-auth/users-admin.test.ts`.
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../../src/types'

const db = new Database(path.resolve(import.meta.dir, '../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const userId = db.query<{ id: string }, [string]>('SELECT id FROM users WHERE username = ?').get('user')!.id
db.close()

export const usersIntendedDeviationsPending: ContractCase[] = [
  // Security fix (P2-R30): legacy hashes a non-string password to null, saves it and drops the user's sessions (200); here 400.
  { name: 'users: update with a non-string password (400)', method: 'PATCH', path: `/api/users/${userId}`, as: 'admin', body: { password: 1 }, mutates: true, dbTables: ['users', 'sessions'] }
]
