import { Database } from 'bun:sqlite'
import { fileURLToPath } from 'node:url'
import type { ParityRoute } from '../types.ts'

// The contract fixture's book library, read at load so a fixture rebuild does not break the route.
const db = new Database(fileURLToPath(new URL('../../../../contract/fixtures/data/config/absdatabase.sqlite', import.meta.url)), { readonly: true })
const row = db.query("SELECT id FROM libraries WHERE mediaType = 'book' ORDER BY displayOrder LIMIT 1").get() as { id: string } | null
db.close()
if (!row) throw new Error('parity shell: the fixture has no book library')
const BOOK_LIBRARY_ID = row.id

export const routes: ParityRoute[] = [
  { name: 'login', path: '/login', actor: 'anon' },
  { name: 'library-home', path: `/library/${BOOK_LIBRARY_ID}`, actor: 'root' },
  { name: 'config', path: '/config', actor: 'root' },
  { name: 'oops', path: '/oops?message=x', actor: 'root' }
]
