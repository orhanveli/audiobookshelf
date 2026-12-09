// NOT registered in cases/index.ts. Register in Task 8/9: these need /api auth (OPTIONS answered 401 by legacy's auth
// middleware) and the cover route (GET answered 404 text "Not Found" by legacy), neither of which the new server has yet.
// ALLOW_CORS unset, anon. Legacy adds Access-Control-* only for an allowed origin on cover/ebook paths.
import type { ContractCase } from '../../src/types'

const ID = '00000000-0000-0000-0000-000000000000'
const cover = `/api/items/${ID}/cover`
const capacitor = { origin: 'capacitor://localhost' }
const evil = { origin: 'https://evil.example' }

export const corsCoverPending: ContractCase[] = [
  { name: 'cors: OPTIONS cover, other origin', method: 'OPTIONS', path: cover, as: 'anon', headers: evil },
  { name: 'cors: OPTIONS cover, no origin', method: 'OPTIONS', path: cover, as: 'anon' },
  { name: 'cors: GET cover, allowed origin', method: 'GET', path: cover, as: 'anon', headers: capacitor },
  { name: 'cors: GET cover, other origin', method: 'GET', path: cover, as: 'anon', headers: evil },
]
