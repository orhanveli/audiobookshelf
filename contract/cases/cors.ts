import type { ContractCase } from '../src/types'

// ALLOW_CORS unset, NODE_ENV=production, no allowedOrigins configured, anonymous. Legacy adds Access-Control-* only for
// an allowed origin (capacitor://localhost, http://localhost) AND an /api/items/:id/(ebook|cover) path, before routing,
// and answers OPTIONS there with 200 "OK". Everywhere else both servers must add nothing.
const ID = '00000000-0000-0000-0000-000000000000'
const cover = `/api/items/${ID}/cover`
const capacitor = { origin: 'capacitor://localhost' }
const evil = { origin: 'https://evil.example' }

export const corsCases: ContractCase[] = [
  // System routes: not cover/ebook paths, so no CORS headers even for an allowed origin.
  { name: 'cors: OPTIONS system route, allowed origin', method: 'OPTIONS', path: '/ping', as: 'anon', headers: capacitor },
  { name: 'cors: GET system route, allowed origin', method: 'GET', path: '/ping', as: 'anon', headers: capacitor },
  { name: 'cors: GET system route, other origin', method: 'GET', path: '/healthcheck', as: 'anon', headers: evil },
  { name: 'cors: OPTIONS system route, no origin', method: 'OPTIONS', path: '/status', as: 'anon' },
  { name: 'cors: HEAD system route', method: 'HEAD', path: '/ping', as: 'anon', headers: capacitor },
  // Cover path: the one place CORS is on without configuration.
  { name: 'cors: OPTIONS cover, allowed origin capacitor://localhost', method: 'OPTIONS', path: cover, as: 'anon', headers: capacitor },
  { name: 'cors: OPTIONS cover, allowed origin http://localhost', method: 'OPTIONS', path: cover, as: 'anon', headers: { origin: 'http://localhost' } },
  { name: 'cors: OPTIONS cover, other origin', method: 'OPTIONS', path: cover, as: 'anon', headers: evil },
  { name: 'cors: OPTIONS cover, no origin', method: 'OPTIONS', path: cover, as: 'anon' },
  { name: 'cors: GET cover, allowed origin', method: 'GET', path: cover, as: 'anon', headers: capacitor },
  { name: 'cors: GET cover, other origin', method: 'GET', path: cover, as: 'anon', headers: evil },
  { name: 'cors: OPTIONS ebook, allowed origin', method: 'OPTIONS', path: `/api/items/${ID}/ebook`, as: 'anon', headers: capacitor }
]
