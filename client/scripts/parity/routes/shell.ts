import type { ParityRoute } from '../types.ts'

// The contract fixture's book library (contract/fixtures/data).
const BOOK_LIBRARY_ID = '379af2fa-e5c0-4e75-9552-b427a18f85b5'

export const routes: ParityRoute[] = [
  { name: 'login', path: '/login', actor: 'anon' },
  { name: 'library-home', path: `/library/${BOOK_LIBRARY_ID}`, actor: 'root' },
  { name: 'config', path: '/config', actor: 'root' },
  { name: 'oops', path: '/oops?message=x', actor: 'root' }
]
