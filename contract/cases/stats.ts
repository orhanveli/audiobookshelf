import type { Actor, ContractCase } from '../src/types'

const actors: Actor[] = ['root', 'admin', 'user', 'restricted', 'guest', 'tagged', 'apikey', 'anon']

export const cases: ContractCase[] = [
  ...actors.map((as): ContractCase => ({ name: `stats: server as ${as}`, method: 'GET', path: '/api/stats/server', as })),
  // The fixture's books, authors and sessions were all created in 2026; the only book with a cover is Book Solo, so
  // legacy's random order cannot change booksAddedWithCovers.
  ...actors.map((as): ContractCase => ({ name: `stats: year 2026 as ${as}`, method: 'GET', path: '/api/stats/year/2026', as })),
  { name: 'stats: year 2025 (nothing added)', method: 'GET', path: '/api/stats/year/2025', as: 'admin' },
  { name: 'stats: year 2027 (totals only)', method: 'GET', path: '/api/stats/year/2027', as: 'admin' },
  { name: 'stats: year abc (400)', method: 'GET', path: '/api/stats/year/abc', as: 'admin' },
  { name: 'stats: year 1999 (400)', method: 'GET', path: '/api/stats/year/1999', as: 'admin' },
  { name: 'stats: year 10000 (400)', method: 'GET', path: '/api/stats/year/10000', as: 'admin' },
  // Number('') is 0, Number('2026.5') is a year inside the range.
  { name: 'stats: year 2026.5', method: 'GET', path: '/api/stats/year/2026.5', as: 'admin' },
  { name: 'stats: year 0x7EA', method: 'GET', path: '/api/stats/year/0x7EA', as: 'admin' },
  { name: 'stats: year undecodable (400)', method: 'GET', path: '/api/stats/year/%E0%A4%A', as: 'admin' },
  // Express decodes the param before the middleware: 400, and no StatsController log line.
  { name: 'stats: year undecodable as user (400)', method: 'GET', path: '/api/stats/year/%E0%A4%A', as: 'user' }
]
