import type { ContractCase } from '../src/types'

const serverVersion = ['/serverVersion'] // 2.38.0 (legacy) vs 2.39.0 (next) by design

export const systemCases: ContractCase[] = [
  { name: 'system: ping', method: 'GET', path: '/ping', as: 'anon' },
  { name: 'system: healthcheck', method: 'GET', path: '/healthcheck', as: 'anon' },
  { name: 'system: status', method: 'GET', path: '/status', as: 'anon', allow: serverVersion }
]
