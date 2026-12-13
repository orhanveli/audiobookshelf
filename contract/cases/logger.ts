import type { Actor, ContractCase } from '../src/types'

// Log lines differ by timestamp, source file and wording of start-up lines; test/admin/daily-log.test.ts pins the entry shape.
// The body length follows the lines, so content-length is masked too.
const admin = (as: Actor): ContractCase => ({
  name: `logger: logger-data as ${as}`,
  method: 'GET',
  path: '/api/logger-data',
  as,
  allow: ['/currentDailyLogs'],
  headerMasks: { 'content-length': '\\d+' }
})

export const cases: ContractCase[] = [admin('admin'), admin('root'), admin('apikey'), ...(['user', 'restricted', 'guest', 'tagged'] as const).map((as): ContractCase => ({ name: `logger: logger-data as ${as} (403)`, method: 'GET', path: '/api/logger-data', as })), { name: 'logger: logger-data as anon (401)', method: 'GET', path: '/api/logger-data', as: 'anon' }]
