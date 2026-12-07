import { afterEach, beforeEach } from 'bun:test'
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp, type AppDeps } from '../../src/app'
import { buildDeps } from '../../src/composition'
import { loadConfig } from '../../src/config'

export const FIXTURE_DB = join(import.meta.dir, '../../../contract/fixtures/data/config/absdatabase.sqlite')
export const BASE = '/audiobookshelf'
// Test-only credentials, see contract/README.md.
export const PASSWORDS = { root: 'contract-root-pw', admin: 'contract-admin-pw', user: 'contract-user-pw' } as const

let dir: string
const opened: AppDeps[] = []

/** Registers per-test temp dir setup/teardown; call once at the top of a describe/file. */
export function useTempDir() {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'abs-auth-'))
  })
  afterEach(() => {
    while (opened.length) opened.pop()!.sqlite.close()
    rmSync(dir, { recursive: true, force: true })
  })
}

/** App on a copy of the contract fixture DB (5 users, one API key), or on a fresh empty DB. */
export async function makeApp(opts: { fixture?: boolean; env?: Record<string, string> } = {}) {
  if (opts.fixture !== false) copyFileSync(FIXTURE_DB, join(dir, 'absdatabase.sqlite'))
  const config = loadConfig({ CONFIG_PATH: dir, METADATA_PATH: join(dir, 'metadata'), SQLITE_CUSTOM_LIB_PATH: process.env.SQLITE_CUSTOM_LIB_PATH, ...opts.env })
  const deps = await buildDeps(config)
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
