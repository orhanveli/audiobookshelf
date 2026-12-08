import { Database } from 'bun:sqlite'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { cases } from '../cases/index'
import { FIXTURE_USERS } from '../fixtures/users'
import { compareResponses, diffParsed, normalizeCaptured, replaceRoots } from './compare'
import { rootPlaceholders, startServers, type ServerHandle } from './servers'
import type { Actor, Captured, ContractCase, ContractRequest, Diff } from './types'

/** Per actor: its access token, and under `refresh:<actor>` the refresh token login returned. */
export type Tokens = Partial<Record<Actor | `refresh:${Actor}`, string>>

const apiKeyToken = (): string => JSON.parse(readFileSync(path.resolve(import.meta.dir, '../fixtures/api-key.json'), 'utf8')).token

/** Tokens are per server (each has its own session table). `anon` has none. `only` limits which users log in (default all). */
export async function loginActors(server: ServerHandle, only?: Set<Actor>): Promise<Tokens> {
  const tokens: Tokens = { apikey: apiKeyToken() }
  for (const [actor, creds] of Object.entries(FIXTURE_USERS)) {
    if (only && !only.has(actor as Actor)) continue
    const res = await fetch(`${server.baseUrl}/login`, {
      method: 'POST',
      // x-return-tokens: keep the refresh token out of cookies; we only need the access token.
      headers: { 'content-type': 'application/json', 'x-return-tokens': 'true' },
      body: JSON.stringify(creds)
    })
    if (res.status !== 200) throw new Error(`${server.name}: login as ${actor} failed with ${res.status}: ${await res.text()}`)
    const { user } = (await res.json()) as { user: { accessToken?: string; refreshToken?: string; token?: string } }
    const token = user.accessToken ?? user.token
    if (!token) throw new Error(`${server.name}: login as ${actor} returned no access token`)
    tokens[actor as Actor] = token
    if (user.refreshToken) tokens[`refresh:${actor as Actor}`] = user.refreshToken
  }
  return tokens
}

/** Fill `{{accessToken}}` / `{{refreshToken}}` with this server's tokens for the request's actor. */
function fillTokens(tokens: Tokens, c: ContractRequest & { name?: string }) {
  const fill = (text: string): string =>
    text.replace(/\{\{(accessToken|refreshToken)\}\}/g, (_m, kind: 'accessToken' | 'refreshToken') => {
      const token = kind === 'accessToken' ? tokens[c.as as Actor] : tokens[`refresh:${c.as as Actor}`]
      if (!token) throw new Error(`case "${c.name}": no ${kind} for actor ${c.as}`)
      return token
    })
  return {
    path: fill(c.path),
    headers: Object.fromEntries(Object.entries(c.headers ?? {}).map(([k, v]) => [k, fill(v)])),
    body: c.body === undefined ? undefined : JSON.parse(fill(JSON.stringify(c.body)))
  }
}

export async function capture(server: ServerHandle, tokens: Tokens, c: ContractRequest): Promise<Captured> {
  const { path: casePath, headers: caseHeaders, body: caseBody } = fillTokens(tokens, c)
  // Header names are case-insensitive: lower-case the case's, then add ours only where the case didn't set one (the case wins).
  const headers: Record<string, string> = Object.fromEntries(Object.entries(caseHeaders).map(([k, v]) => [k.toLowerCase(), v]))
  if (c.as !== 'anon') {
    const token = tokens[c.as]
    if (!token) throw new Error(`no token for actor ${c.as}`)
    headers['authorization'] ??= `Bearer ${token}`
  }
  if (caseBody !== undefined) headers['content-type'] ??= 'application/json'
  const res = await fetch(`${server.baseUrl}${casePath}`, {
    method: c.method,
    headers,
    body: caseBody === undefined ? undefined : JSON.stringify(caseBody),
    redirect: 'manual'
  })
  const out: Record<string, string> = {}
  res.headers.forEach((v, k) => {
    if (k !== 'set-cookie') out[k] = v
  })
  const cookies = res.headers.getSetCookie()
  if (cookies.length) out['set-cookie'] = cookies.join('\n')
  // R14: each server's own config/metadata roots become <CONFIG>/<METADATA> before comparing.
  return normalizeCaptured({ status: res.status, headers: out, body: new Uint8Array(await res.arrayBuffer()) }, rootPlaceholders(server))
}

/** A case's `setup`: send its requests to this server in order. A failing request is a broken case, so it throws. */
export async function runSetup(server: ServerHandle, tokens: Tokens, caseName: string, setup: ContractRequest[]): Promise<void> {
  for (const request of setup) {
    const { status } = await capture(server, tokens, request)
    if (status >= 400) throw new Error(`${caseName}: setup ${request.method} ${request.path} as ${request.as} answered ${status} on ${server.name}`)
  }
}

export interface RunGroup {
  cases: ContractCase[]
  env?: Record<string, string>
  /** Every actor the group's cases and setup requests use: only these log in. */
  actors: Set<Actor>
  area: 'ro' | 'mut'
}

/**
 * Read-only cases share one server pair and run in file order. A case that changes server state (`mutates`), the
 * environment (`env`) or the settings (`setup`) gets a fresh pair of its own.
 */
export function runGroups(selected: ContractCase[]): RunGroup[] {
  const actorsOf = (cases: ContractCase[]) => new Set(cases.flatMap((c) => [c.as, ...(c.setup ?? []).map((r) => r.as)]))
  const isolated = (c: ContractCase) => c.mutates || !!c.setup?.length || !!c.env
  const shared = selected.filter((c) => !isolated(c))
  const groups: RunGroup[] = shared.length ? [{ cases: shared, actors: actorsOf(shared), area: 'ro' }] : []
  for (const c of selected.filter(isolated)) groups.push({ cases: [c], env: c.env, actors: actorsOf([c]), area: 'mut' })
  return groups
}

function readTables(server: ServerHandle, tables: string[]) {
  const db = new Database(path.join(server.configDir, 'absdatabase.sqlite'), { readonly: true })
  try {
    const roots = rootPlaceholders(server)
    const norm = (row: Record<string, unknown>) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v === 'string' ? replaceRoots(v, roots) : v]))
    return Object.fromEntries(tables.map((t) => [t, db.query<Record<string, unknown>, []>(`SELECT * FROM "${t}" ORDER BY rowid`).all().map(norm)]))
  } finally {
    db.close()
  }
}

async function runCase(legacy: ServerHandle, next: ServerHandle, lt: Tokens, nt: Tokens, c: ContractCase): Promise<Diff[]> {
  // `repeat`: earlier sends only move server state (rate limiter); the last response is the one compared.
  for (let i = 1; i < (c.repeat ?? 1); i++) await Promise.all([capture(legacy, lt, c), capture(next, nt, c)])
  const [a, b] = [await capture(legacy, lt, c), await capture(next, nt, c)]
  const diffs = compareResponses(a, b, c)
  if (c.mutates && c.dbTables?.length) {
    const d = diffParsed(readTables(legacy, c.dbTables), readTables(next, c.dbTables), c.allow ?? [])
    if (d) diffs.push({ kind: 'db', ...d })
  }
  return diffs
}

const show = (v: unknown) => {
  const s = typeof v === 'string' ? v : JSON.stringify(v)
  return s && s.length > 300 ? `${s.slice(0, 300)}…` : s
}

export async function main(argv: string[]): Promise<number> {
  const i = argv.indexOf('--case')
  const filter = i >= 0 ? argv[i + 1] : undefined
  if (i >= 0 && !filter) {
    console.error('--case needs a value')
    return 2
  }
  const selected = cases.filter((c) => !filter || c.name.includes(filter))
  if (selected.length === 0) {
    console.log(filter ? `no case matches "${filter}"` : 'no cases registered')
    return filter ? 1 : 0
  }

  let failed = 0
  const report = (c: ContractCase, diffs: Diff[]) => {
    if (!diffs.length) return console.log(`ok   ${c.name}`)
    failed++
    console.log(`FAIL ${c.name}`)
    for (const d of diffs) console.log(`  ${d.kind}${d.path ? ` ${d.path}` : ''}\n    legacy: ${show(d.legacy)}\n    next:   ${show(d.next)}`)
  }

  for (const group of runGroups(selected)) {
    const s = await startServers({ area: group.area, env: group.env })
    try {
      // Only log in the actors this group uses, so anon-only cases run before the next server has /login.
      const [lt, nt] = [await loginActors(s.legacy, group.actors), await loginActors(s.next, group.actors)]
      for (const c of group.cases) {
        if (c.setup?.length) await Promise.all([runSetup(s.legacy, lt, c.name, c.setup), runSetup(s.next, nt, c.name, c.setup)])
        report(c, await runCase(s.legacy, s.next, lt, nt, c))
      }
    } finally {
      await s.stop()
    }
  }

  console.log(failed ? `\n${failed} of ${selected.length} case(s) differ` : `\nall ${selected.length} case(s) match`)
  return failed ? 1 : 0
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)))
