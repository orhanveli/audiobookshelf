import { Database } from 'bun:sqlite'
import { afterEach, beforeEach, expect, spyOn, type Mock } from 'bun:test'
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../../src/app'
import type { AppDeps } from '../../src/deps'
import { buildDeps } from '../../src/composition'
import { loadConfig } from '../../src/config'
import type { Plan3Ports } from '../../src/ports'

export const FIXTURE_DB = join(import.meta.dir, '../../../contract/fixtures/data/config/absdatabase.sqlite')
export const BASE = '/audiobookshelf'
// Test-only credentials, see contract/README.md.
export const PASSWORDS = { root: 'contract-root-pw', admin: 'contract-admin-pw', user: 'contract-user-pw', restricted: 'contract-restricted-pw' } as const

let dir: string
const opened: AppDeps[] = []

/** First console argument of every `logger` line: `[YYYY-MM-DD HH:mm:ss.SSS] LEVEL:`. The message is the second argument. */
export const logPrefix = (level: 'INFO' | 'WARN' | 'ERROR' | 'FATAL') => expect.stringMatching(new RegExp(`^\\[\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}:\\d{2}\\.\\d{3}\\] ${level}:$`))

/** Console output of the current test (the server logs failed logins and rate-limit hits); silenced, assert on these. */
export const logs = {} as { error: Mock<typeof console.error>; warn: Mock<typeof console.warn>; info: Mock<typeof console.info> }

/** Registers per-test temp dir setup/teardown; call once at the top of a describe/file. */
export function useTempDir() {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'abs-auth-'))
    for (const level of ['error', 'warn', 'info'] as const) logs[level] = spyOn(console, level).mockImplementation(() => {}) as never
  })
  afterEach(() => {
    while (opened.length) {
      const deps = opened.pop()!
      deps.shares.close()
      deps.sqlite.close()
    }
    for (const level of ['error', 'warn', 'info'] as const) logs[level].mockRestore()
    rmSync(dir, { recursive: true, force: true })
  })
}

/** What the fixture DB holds that tokens depend on; read from it so a rebuilt fixture keeps the tests valid. */
export function fixtureIdentity() {
  const db = new Database(FIXTURE_DB, { readonly: true })
  try {
    const secret = JSON.parse(db.query<{ value: string }, []>("SELECT value FROM settings WHERE key = 'server-settings'").get()!.value).tokenSecret as string
    const userId = db.query<{ id: string }, []>("SELECT id FROM users WHERE username = 'user'").get()!.id
    return { secret, userId }
  } finally {
    db.close()
  }
}

// @ts-expect-error legacy CommonJS, no types
const legacyJwt = (await import('../../../legacy/server/libs/jsonwebtoken')).default as { sign(payload: object, secret: string): string }

/** Tokens minted by the legacy `jsonwebtoken` with the fixture secret: the oracle for what clients hold today. */
export const legacyTokens = (() => {
  const { secret, userId } = fixtureIdentity()
  const farFuture = 4_102_444_800
  return {
    userId,
    accessToken: legacyJwt.sign({ userId, username: 'user', jti: 'fixture-access', type: 'access', exp: farFuture }, secret),
    refreshToken: legacyJwt.sign({ userId, username: 'user', jti: 'fixture-refresh', type: 'refresh', exp: farFuture }, secret),
    oldNoExpToken: legacyJwt.sign({ userId, username: 'user' }, secret),
    oldUserIdToken: legacyJwt.sign({ userId: 'legacy-old-user-id', username: 'user' }, secret)
  }
})()

/** App on a copy of the contract fixture DB (5 users, one API key), or on a fresh empty DB. `ports`: e.g. `recordingPorts().ports` (default: the real ports). */
export async function makeApp(opts: { fixture?: boolean; env?: Record<string, string>; ports?: Plan3Ports } = {}) {
  if (opts.fixture !== false) copyFileSync(FIXTURE_DB, join(dir, 'absdatabase.sqlite'))
  const config = loadConfig({ CONFIG_PATH: dir, METADATA_PATH: join(dir, 'metadata'), CLIENT_DIST_PATH: join(dir, 'no-client'), SQLITE_CUSTOM_LIB_PATH: process.env.SQLITE_CUSTOM_LIB_PATH, ...opts.env })
  const deps = await buildDeps(config, { ports: opts.ports })
  opened.push(deps)
  return { app: createApp(deps), deps }
}

export const post = (app: { request: (p: string, i?: RequestInit) => Response | Promise<Response> }, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(`${BASE}${path}`, {
    method: 'POST',
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body)
  })

export const login = (app: Parameters<typeof post>[0], username: keyof typeof PASSWORDS, headers: Record<string, string> = {}) =>
  post(app, '/login', { username, password: PASSWORDS[username] }, headers)
