import { Database } from 'bun:sqlite'
import { createHmac } from 'node:crypto'
import path from 'node:path'
import { FIXTURE_USERS } from '../fixtures/users'
import type { Actor, ContractCase } from '../src/types'

// What legitimately differs between the two servers on every login-shaped response.
const loginAllow = [
  '/user/accessToken', // random jti + iat in each server's JWT
  '/serverSettings/version' // legacy 2.38.0 vs next 2.39.0 by design
]

// A refresh token with a valid signature (the fixture secret) and a far-future exp that no session holds: exactly what a
// logged-out (revoked) token looks like to /auth/refresh, since logout deletes the session row. Built from the fixture
// so a rebuilt fixture (new secret, new user ids) keeps working.
function sessionlessRefreshToken(): string {
  const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
  try {
    const secret = JSON.parse(db.query<{ value: string }, []>("SELECT value FROM settings WHERE key = 'server-settings'").get()!.value).tokenSecret as string
    const user = db.query<{ id: string }, []>("SELECT id FROM users WHERE username = 'user'").get()!
    const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')
    const unsigned = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ userId: user.id, username: 'user', jti: 'contract-revoked', type: 'refresh', iat: 1_700_000_000, exp: 4_102_444_800 })}`
    return `${unsigned}.${createHmac('sha256', secret).update(unsigned).digest('base64url')}`
  } finally {
    db.close()
  }
}
const revoked = sessionlessRefreshToken()

const loginAs = (actor: Exclude<Actor, 'apikey' | 'anon' | 'tagged'>): ContractCase => ({
  name: `auth: login as ${actor}`,
  method: 'POST',
  path: '/login',
  as: 'anon',
  body: FIXTURE_USERS[actor],
  allow: loginAllow
})

export const cases: ContractCase[] = [
  ...(['root', 'admin', 'user', 'restricted', 'guest'] as const).map(loginAs),
  { name: 'auth: login, refresh token in body (x-return-tokens)', method: 'POST', path: '/login', as: 'anon', headers: { 'x-return-tokens': 'true' }, body: FIXTURE_USERS.user, allow: [...loginAllow, '/user/refreshToken' /* random jti + iat */] },
  { name: 'auth: login, username in other case', method: 'POST', path: '/login', as: 'anon', body: { username: 'USER', password: FIXTURE_USERS.user.password }, allow: loginAllow },
  { name: 'auth: login, wrong password', method: 'POST', path: '/login', as: 'anon', body: { username: 'user', password: 'wrong' } },
  { name: 'auth: login, unknown user', method: 'POST', path: '/login', as: 'anon', body: { username: 'nobody', password: 'x' } },
  { name: 'auth: login, empty password', method: 'POST', path: '/login', as: 'anon', body: { username: 'user', password: '' } },
  { name: 'auth: login, non-string password', method: 'POST', path: '/login', as: 'anon', body: { username: 'user', password: 5 } },
  { name: 'auth: login, no body', method: 'POST', path: '/login', as: 'anon' },
  { name: 'auth: login, empty object', method: 'POST', path: '/login', as: 'anon', body: {} },
  { name: 'auth: login, username only', method: 'POST', path: '/login', as: 'anon', body: { username: 'user' } },
  // 40 failed attempts per window (shared by all clients); the 41st is answered 429. Unknown user: no bcrypt cost per attempt.
  { name: 'auth: login rate limit after 40 failures', method: 'POST', path: '/login', as: 'anon', body: { username: 'nobody', password: 'x' }, repeat: 41, mutates: true },
  { name: 'auth: login OPTIONS', method: 'OPTIONS', path: '/login', as: 'anon' },

  { name: 'auth: refresh via cookie', method: 'POST', path: '/auth/refresh', as: 'user', headers: { cookie: 'refresh_token={{refreshToken}}' }, allow: loginAllow, mutates: true },
  { name: 'auth: refresh via x-refresh-token', method: 'POST', path: '/auth/refresh', as: 'user', headers: { 'x-refresh-token': '{{refreshToken}}' }, allow: [...loginAllow, '/user/refreshToken' /* rotated token, random jti + iat */], mutates: true },
  { name: 'auth: refresh without a token', method: 'POST', path: '/auth/refresh', as: 'anon' },
  { name: 'auth: refresh with garbage', method: 'POST', path: '/auth/refresh', as: 'anon', headers: { 'x-refresh-token': 'garbage' } },
  { name: 'auth: refresh with a revoked token', method: 'POST', path: '/auth/refresh', as: 'anon', headers: { 'x-refresh-token': revoked } },
  { name: 'auth: refresh with an access token', method: 'POST', path: '/auth/refresh', as: 'user', headers: { 'x-refresh-token': '{{accessToken}}' } },

  { name: 'auth: logout with cookie', method: 'POST', path: '/logout', as: 'user', headers: { cookie: 'refresh_token={{refreshToken}}' }, mutates: true, dbTables: ['sessions'] },
  { name: 'auth: logout with x-refresh-token', method: 'POST', path: '/logout', as: 'user', headers: { 'x-refresh-token': '{{refreshToken}}' }, mutates: true, dbTables: ['sessions'] },
  { name: 'auth: logout all devices', method: 'POST', path: '/logout?allDevices=1', as: 'user', headers: { cookie: 'refresh_token={{refreshToken}}' }, mutates: true, dbTables: ['sessions'] },
  { name: 'auth: logout without a token', method: 'POST', path: '/logout', as: 'anon' },

  { name: 'auth: init when already initialised', method: 'POST', path: '/init', as: 'anon', body: { newRoot: { username: 'x', password: 'y' } } },

  // Auth runs before route matching.
  { name: 'auth: unknown /api path, anonymous', method: 'GET', path: '/api/nope', as: 'anon' },
  { name: 'auth: unknown /api path, signed in', method: 'GET', path: '/api/nope', as: 'user' },
  { name: 'auth: unknown /api path, API key', method: 'GET', path: '/api/nope', as: 'apikey' },
  { name: 'auth: unknown /api path, bad bearer token', method: 'GET', path: '/api/nope', as: 'anon', headers: { authorization: 'Bearer garbage' } },
  { name: 'auth: unknown /api path, token in query', method: 'GET', path: '/api/nope?token={{accessToken}}', as: 'user', headers: { authorization: 'Basic ignored' } },
  { name: 'auth: unknown /api path, refresh token as access token', method: 'GET', path: '/api/nope', as: 'user', headers: { authorization: `Bearer ${revoked}` } },
  { name: 'auth: unknown /api path, POST anonymous', method: 'POST', path: '/api/nope', as: 'anon' }
]
