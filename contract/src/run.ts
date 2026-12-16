import { Database } from 'bun:sqlite'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { cases } from '../cases/index'
import { FIXTURE_USERS } from '../fixtures/users'
import { socketCases } from '../sockets/index'
import { compareResponses, diffParsed, normalizeCaptured, replaceRoots } from './compare'
import { rootPlaceholders, startServers, type ServerHandle } from './servers'
import { compareTranscripts, runSocketCase, type SocketTranscript } from './sockets'
import { startStubServer, type StubServer } from '../stubs/index'
import { isSocketCase, type Actor, type AnyCase, type Captured, type ContractCase, type ContractRequest, type Diff, type MultipartFile, type SocketCase } from './types'

/** Per actor: its access token, under `refresh:<actor>` the refresh token login returned, under `var:<name>` a value a case's `capture` saved. */
export type Tokens = Partial<Record<Actor | `refresh:${Actor}` | `var:${string}`, string>>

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

/**
 * Fill `{{accessToken}}` / `{{refreshToken}}` with this server's tokens for the request's actor, `{{stubOrigin}}` with the stub's
 * origin, `{{media}}` with this server's own media root (a path the request names, such as a library file to use as a cover),
 * `{{var:<name>}}` with the value an earlier case's `capture` saved on this server, and `{{setup.<n>.<key>…}}` with a value from
 * the JSON body this server answered to the case's setup request `n`.
 */
export function placeholderFiller(tokens: Tokens, as: Actor, caseName: string | undefined, stubOrigin?: string, mediaDir?: string, setupBodies: unknown[] = []) {
  const value = (placeholder: string): string => {
    if (placeholder.startsWith('var:')) {
      const saved = tokens[placeholder as `var:${string}`]
      if (saved === undefined) throw new Error(`case "${caseName}": no captured ${placeholder}`)
      return saved
    }
    if (placeholder === 'media') {
      if (!mediaDir) throw new Error(`case "${caseName}": {{media}} but no media root`)
      return mediaDir
    }
    if (placeholder === 'stubOrigin') {
      if (!stubOrigin) throw new Error(`case "${caseName}": {{stubOrigin}} but no stub server is running`)
      return stubOrigin
    }
    if (placeholder.startsWith('setup.')) return setupValue(caseName, placeholder, setupBodies)
    const token = placeholder === 'accessToken' ? tokens[as] : tokens[`refresh:${as}`]
    if (!token) throw new Error(`case "${caseName}": no ${placeholder} for actor ${as}`)
    return token
  }
  const fill = (text: string, escape: (v: string) => string = (v) => v): string => {
    // `{{setup.0}}` or `{{setup.x.id}}` do not match PLACEHOLDER: a broken case, not a literal. Scanned on the template, so a substituted value cannot fail it.
    const broken = /\{\{setup[.}][^}]*\}?\}?/.exec(text.replace(PLACEHOLDER, ''))
    if (broken) throw new Error(`case "${caseName}": ${broken[0]} is not {{setup.<n>.<key>…}}`)
    return text.replace(PLACEHOLDER, (_m, placeholder: string) => escape(value(placeholder)))
  }
  // A value inside JSON (a body, emit args) lands inside a JSON string: escape it as one.
  const fillJson = (v: unknown): unknown => JSON.parse(fill(JSON.stringify(v), (t) => JSON.stringify(t).slice(1, -1)))
  return { fill, fillJson }
}

function fillTokens(tokens: Tokens, c: ContractRequest & { name?: string }, stubOrigin?: string, mediaDir?: string, setupBodies: unknown[] = []) {
  const { fill, fillJson } = placeholderFiller(tokens, c.as, c.name, stubOrigin, mediaDir, setupBodies)
  return {
    path: fill(c.path),
    headers: Object.fromEntries(Object.entries(c.headers ?? {}).map(([k, v]) => [k, fill(v)])),
    body: c.body === undefined ? undefined : fillJson(c.body),
    multipart: c.multipart && { fields: Object.fromEntries(Object.entries(c.multipart.fields ?? {}).map(([k, v]) => [k, Array.isArray(v) ? v.map((f) => fill(f)) : fill(v)])), files: (c.multipart.files ?? []).map((f) => {
      if ((f.content === undefined) === (f.contentBase64 === undefined)) throw new Error(`case "${c.name}": multipart file "${f.filename}" needs exactly one of \`content\` / \`contentBase64\``)
      return f
    }) }
  }
}

const PLACEHOLDER = /\{\{(accessToken|refreshToken|stubOrigin|media|var:\w+|setup\.\d+(?:\.[^.{}]+)+)\}\}/g

/** `setup.<n>.<key>.<key>…`: a string or number at that key path of setup response `n` (array indexes are keys too). Anything else is a broken case. */
function setupValue(caseName: string | undefined, placeholder: string, setupBodies: unknown[]): string {
  const [, n, ...keys] = placeholder.split('.')
  if (Number(n) >= setupBodies.length) throw new Error(`case "${caseName}": {{${placeholder}}} but setup request ${n} has not run`)
  let node: unknown = setupBodies[Number(n)]
  for (const key of keys) node = node !== null && typeof node === 'object' && Object.hasOwn(node, key) ? (node as Record<string, unknown>)[key] : undefined
  if (typeof node !== 'string' && typeof node !== 'number') throw new Error(`case "${caseName}": {{${placeholder}}} is not a string or number in the setup response`)
  return String(node)
}

function formData(multipart: { fields: Record<string, string | string[]>; files: MultipartFile[] }): FormData {
  const form = new FormData()
  for (const [name, value] of Object.entries(multipart.fields)) for (const v of [value].flat()) form.append(name, v)
  for (const file of multipart.files) form.append(file.field, new Blob([file.contentBase64 === undefined ? file.content! : Buffer.from(file.contentBase64, 'base64')]), file.filename)
  return form
}

/** True when any selected case (its request or its `setup`) uses `{{stubOrigin}}`: then the stub server runs for the whole run. */
export function needsStub(selected: AnyCase[]): boolean {
  const uses = (r: ContractRequest) => JSON.stringify([r.path, r.headers, r.body, r.multipart?.fields]).includes('{{stubOrigin}}')
  // A socket case: its setup, http steps, emit args and auth tokens.
  return selected.some((c) => (isSocketCase(c) ? JSON.stringify([c.clients, c.steps]).includes('{{stubOrigin}}') : uses(c)) || (c.setup ?? []).some(uses))
}

export async function startStubIfNeeded(selected: AnyCase[], dir?: string): Promise<StubServer | undefined> {
  return needsStub(selected) ? startStubServer(dir) : undefined
}

export async function capture(server: ServerHandle, tokens: Tokens, c: ContractRequest, stubOrigin?: string, setupBodies: unknown[] = []): Promise<Captured> {
  // An actor without a login (S2 adds `tagged` to the fixture) must never go out as anonymous; checked before any placeholder fill.
  if (c.as !== 'anon' && !tokens[c.as]) throw new Error(`no fixture credentials for actor "${c.as}"`)
  const { path: casePath, headers: caseHeaders, body: caseBody, multipart } = fillTokens(tokens, c, stubOrigin, server.mediaDir, setupBodies)
  // Header names are case-insensitive: lower-case the case's, then add ours only where the case didn't set one (the case wins).
  const headers: Record<string, string> = Object.fromEntries(Object.entries(caseHeaders).map(([k, v]) => [k.toLowerCase(), v]))
  if (c.as !== 'anon') {
    headers['authorization'] ??= `Bearer ${tokens[c.as]}`
  }
  if (caseBody !== undefined) headers['content-type'] ??= 'application/json'
  const res = await fetch(`${server.baseUrl}${casePath}`, {
    method: c.method,
    headers,
    body: multipart ? formData(multipart) : caseBody === undefined ? undefined : JSON.stringify(caseBody),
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

/** A case's `capture`: save each pointer's value from this server's JSON response as `var:<name>`, for `{{var:<name>}}` in later cases. */
export function saveCaptures(tokens: Tokens, c: ContractCase, res: Captured): void {
  if (!c.capture) return
  let body: unknown
  try {
    body = JSON.parse(new TextDecoder().decode(res.body))
  } catch {
    throw new Error(`case "${c.name}": capture needs a JSON body`)
  }
  for (const [name, pointer] of Object.entries(c.capture)) {
    let value: unknown = body
    for (const part of pointer
      .split('/')
      .slice(1)
      .map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~')))
      value = (value as Record<string, unknown> | null)?.[part]
    if (value === undefined || value === null || typeof value === 'object') throw new Error(`case "${c.name}": capture ${name}: ${pointer} not in the response`)
    tokens[`var:${name}`] = String(value)
  }
}

/**
 * A case's `setup`: send its requests to this server in order. A failing request is a broken case, so it throws. Answers each
 * request's parsed JSON body (`undefined` for a non-JSON one), for the `{{setup.<n>…}}` placeholders of later requests and the case.
 */
export async function runSetup(server: ServerHandle, tokens: Tokens, caseName: string, setup: ContractRequest[], stubOrigin?: string): Promise<unknown[]> {
  const bodies: unknown[] = []
  for (const request of setup) {
    const res = await capture(server, tokens, { ...request, name: caseName } as ContractRequest, stubOrigin, bodies)
    if (res.status >= 400) throw new Error(`${caseName}: setup ${request.method} ${request.path} as ${request.as} answered ${res.status} on ${server.name}`)
    const isJson = (res.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')
    if (!isJson) {
      bodies.push(undefined)
      continue
    }
    try {
      bodies.push(JSON.parse(new TextDecoder().decode(res.body)))
    } catch {
      throw new Error(`${caseName}: setup ${request.method} ${request.path} answered non-JSON on ${server.name}`)
    }
  }
  return bodies
}

export interface RunGroup {
  cases: AnyCase[]
  env?: Record<string, string>
  /** Every actor the group's cases and setup requests use: only these log in. */
  actors: Set<Actor>
  area: 'ro' | 'mut'
}

/**
 * Read-only cases share one server pair and run in file order. A case that changes server state (`mutates`), the
 * environment (`env`) or the settings (`setup`) gets a fresh pair of its own, unless it names a `pairGroup`: then every
 * isolated case with that name shares one fresh pair, in input order (placed where its first member is).
 */
export function runGroups(selected: AnyCase[]): RunGroup[] {
  // A socket case's actors: its clients' and its http steps'.
  const own = (c: AnyCase): Actor[] => (isSocketCase(c) ? [...Object.values(c.clients).map((s) => s.as), ...c.steps.flatMap((s) => ('http' in s ? [s.http.as] : []))] : [c.as])
  const actorsOf = (cases: AnyCase[]) => new Set(cases.flatMap((c) => [...own(c), ...(c.setup ?? []).map((r) => r.as)]))
  const isolated = (c: AnyCase) => c.mutates || !!c.setup?.length || !!c.env
  const shared = selected.filter((c) => !isolated(c))
  const groups: RunGroup[] = shared.length ? [{ cases: shared, actors: actorsOf(shared), area: 'ro' }] : []
  for (const c of selected) {
    if (!isSocketCase(c) && c.files?.length && !c.mutates) throw new Error(`case "${c.name}": \`files\` is compared only after a mutating case; add \`mutates: true\``)
    // A mask that never applies would hide a broken case.
    if (c.dbMasks && !(c.mutates && c.dbTables?.length)) throw new Error(`case "${c.name}": \`dbMasks\` applies only to the \`dbTables\` of a mutating case`)
    for (const t of Object.keys(c.dbMasks ?? {})) if (!c.dbTables!.includes(t)) throw new Error(`case "${c.name}": dbMasks "${t}" is not in dbTables`)
    // Transcript (`/<client>/…`) and DB (`/<table>/…`) pointers share one `allow` list: a shared first segment would mask both.
    if (isSocketCase(c)) for (const name of Object.keys(c.clients)) if (c.dbTables?.includes(name)) throw new Error(`case "${c.name}": client "${name}" has the name of a dbTables table; rename the client`)
  }
  const named = new Map<string, RunGroup>()
  for (const c of selected.filter(isolated)) {
    const group = c.pairGroup === undefined ? undefined : named.get(c.pairGroup)
    if (!group) {
      const g: RunGroup = { cases: [c], env: c.env, actors: actorsOf([c]), area: 'mut' }
      groups.push(g)
      if (c.pairGroup !== undefined) named.set(c.pairGroup, g)
      continue
    }
    if (JSON.stringify(group.env ?? {}) !== JSON.stringify(c.env ?? {})) throw new Error(`pairGroup "${c.pairGroup}": "${c.name}" has a different env than "${group.cases[0]!.name}"; one server pair has one environment`)
    group.cases.push(c)
    for (const a of actorsOf([c])) group.actors.add(a)
  }
  return groups
}

/** `--shard i/n` (1-based), or undefined when the value is not that. */
export function parseShard(value: string): { index: number; total: number } | undefined {
  const m = /^(\d+)\/(\d+)$/.exec(value)
  const [index, total] = m ? [Number(m[1]), Number(m[2])] : [0, 0]
  return index >= 1 && index <= total ? { index, total } : undefined
}

/** FNV-1a: a fixed function of the name, so a group lands in the same shard on every machine and Bun version. */
const hash = (s: string) => [...new TextEncoder().encode(s)].reduce((h, b) => Math.imul(h ^ b, 16777619) >>> 0, 2166136261)

/** The run groups of one shard: split by a stable hash of the group's first case name, so shards stay whole groups. */
export function selectShard(groups: RunGroup[], { index, total }: { index: number; total: number }): RunGroup[] {
  return groups.filter((g) => hash(g.cases[0]!.name) % total === index - 1)
}

/** `dbTables`, roots replaced and each table's `dbMasks` applied to its string values. */
function readTables(server: ServerHandle, tables: string[], masks: Record<string, string[]> = {}) {
  const db = new Database(path.join(server.configDir, 'absdatabase.sqlite'), { readonly: true })
  try {
    const roots = rootPlaceholders(server)
    const norm = (t: string) => (row: Record<string, unknown>) =>
      Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v === 'string' ? (masks[t] ?? []).reduce((text, src) => text.replace(new RegExp(src, 'g'), '<MASKED>'), replaceRoots(v, roots)) : v]))
    return Object.fromEntries(tables.map((t) => [t, db.query<Record<string, unknown>, []>(`SELECT * FROM "${t}" ORDER BY rowid`).all().map(norm(t))]))
  } finally {
    db.close()
  }
}

/** A mutating case's `dbTables` on both servers, after its `dbMasks`, with its `allow` pointers (`runGroups` validated the masks). */
export function compareDb(legacy: ServerHandle, next: ServerHandle, c: AnyCase): Diff[] {
  if (!c.mutates || !c.dbTables?.length) return []
  const d = diffParsed(readTables(legacy, c.dbTables, c.dbMasks), readTables(next, c.dbTables, c.dbMasks), c.allow ?? [])
  return d ? [{ kind: 'db', ...d }] : []
}

/** `files` after a mutating case: per path, does it exist on both servers, then are the bytes equal. */
export function compareFiles(legacy: ServerHandle, next: ServerHandle, c: ContractCase): Diff[] {
  const diffs: Diff[] = []
  for (const file of c.files ?? []) {
    const m = /^<(MEDIA|METADATA)>\/(.+)$/.exec(file)
    if (!m) throw new Error(`case "${c.name}": files entry "${file}" must start with <MEDIA>/ or <METADATA>/`)
    const on = (s: ServerHandle) => {
      const root = path.resolve(m[1] === 'MEDIA' ? s.mediaDir : s.metadataDir)
      const full = path.resolve(root, m[2]!)
      if (!full.startsWith(root + path.sep)) throw new Error(`case "${c.name}": files entry "${file}" leaves ${m[1]}`)
      return full
    }
    const [a, b] = [on(legacy), on(next)]
    const [ea, eb] = [existsSync(a), existsSync(b)]
    if (ea !== eb) diffs.push({ kind: 'file', path: file, legacy: ea ? 'exists' : 'missing', next: eb ? 'exists' : 'missing' })
    else if (ea) {
      // shortcut: reads whole files into memory, fine for fixtures; a directory entry throws EISDIR.
      const [ba, bb] = [readFileSync(a), readFileSync(b)]
      if (Buffer.compare(ba, bb) !== 0) diffs.push({ kind: 'file', path: file, legacy: `${ba.length} bytes`, next: `${bb.length} bytes, content differs` })
    }
  }
  return diffs
}

async function runCase(legacy: ServerHandle, next: ServerHandle, lt: Tokens, nt: Tokens, c: ContractCase, stubOrigin?: string, setupBodies: [unknown[], unknown[]] = [[], []]): Promise<Diff[]> {
  const [la, nb] = setupBodies
  // `repeat`: earlier sends only move server state (rate limiter); the last response is the one compared.
  for (let i = 1; i < (c.repeat ?? 1); i++) await Promise.all([capture(legacy, lt, c, stubOrigin, la), capture(next, nt, c, stubOrigin, nb)])
  const [a, b] = [await capture(legacy, lt, c, stubOrigin, la), await capture(next, nt, c, stubOrigin, nb)]
  const diffs = compareResponses(a, b, c)
  saveCaptures(lt, c, a)
  saveCaptures(nt, c, b)
  diffs.push(...compareDb(legacy, next, c))
  if (c.mutates) diffs.push(...compareFiles(legacy, next, c))
  return diffs
}

/**
 * A socket case on both servers at once (each transcript is its own; the case runs its own `setup`). A harness error on one side
 * is thrown only after the other side has finished and disconnected, so the servers are never stopped under a running case.
 */
export async function runSocketPair(legacy: ServerHandle, next: ServerHandle, lt: Tokens, nt: Tokens, c: SocketCase, stubOrigin?: string): Promise<[SocketTranscript, SocketTranscript]> {
  const [a, b] = await Promise.allSettled([runSocketCase(legacy, lt, c, stubOrigin), runSocketCase(next, nt, c, stubOrigin)])
  if (a.status === 'rejected') throw a.reason
  if (b.status === 'rejected') throw b.reason
  return [a.value, b.value]
}

/** `--case` matches anywhere in the name (so `'sockets: auth'` selects every socket auth case); HTTP cases first, then socket cases. */
export function selectCases(filter: string | undefined, all: AnyCase[] = [...cases, ...socketCases]): AnyCase[] {
  return all.filter((c) => !filter || c.name.includes(filter))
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
  const j = argv.indexOf('--shard')
  const shard = j >= 0 ? parseShard(argv[j + 1] ?? '') : undefined
  if (j >= 0 && !shard) {
    console.error('--shard needs i/n, e.g. 2/4 (1 <= i <= n)')
    return 2
  }
  const selected = selectCases(filter)
  if (selected.length === 0) {
    console.log(filter ? `no case matches "${filter}"` : 'no cases registered')
    return filter ? 1 : 0
  }
  const allGroups = runGroups(selected)
  const groups = shard ? selectShard(allGroups, shard) : allGroups
  const inRun = groups.flatMap((g) => g.cases)
  if (shard && inRun.length === 0) {
    console.log(`shard ${shard.index}/${shard.total} has no groups`)
    return 0
  }

  let failed = 0
  const report = (c: AnyCase, diffs: Diff[]) => {
    if (!diffs.length) return console.log(`ok   ${c.name}`)
    failed++
    console.log(`FAIL ${c.name}`)
    for (const d of diffs) console.log(`  ${d.kind}${d.path ? ` ${d.path}` : ''}\n    legacy: ${show(d.legacy)}\n    next:   ${show(d.next)}`)
  }

  const stub = await startStubIfNeeded(inRun)
  try {
    for (const group of groups) {
      const s = await startServers({ area: group.area, env: group.env, ownMedia: group.area === 'mut' })
      try {
        // Only log in the actors this group uses, so anon-only cases run before the next server has /login.
        const [lt, nt] = [await loginActors(s.legacy, group.actors), await loginActors(s.next, group.actors)]
        for (const c of group.cases) {
          if (isSocketCase(c)) {
            // Both servers at once: each transcript is its own; a socket case runs its own `setup`.
            const [a, b] = await runSocketPair(s.legacy, s.next, lt, nt, c, stub?.origin)
            report(c, [...compareTranscripts(a, b, c), ...compareDb(s.legacy, s.next, c)])
            continue
          }
          const setupBodies: [unknown[], unknown[]] = c.setup?.length ? await Promise.all([runSetup(s.legacy, lt, c.name, c.setup, stub?.origin), runSetup(s.next, nt, c.name, c.setup, stub?.origin)]) : [[], []]
          report(c, await runCase(s.legacy, s.next, lt, nt, c, stub?.origin, setupBodies))
        }
      } finally {
        await s.stop()
      }
    }
  } finally {
    await stub?.stop()
  }

  console.log(failed ? `\n${failed} of ${inRun.length} case(s) differ` : `\nall ${inRun.length} case(s) match`)
  return failed ? 1 : 0
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)))
