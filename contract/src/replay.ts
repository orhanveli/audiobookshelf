/** The mutating cases of the suite, many on one database: `rollback.ts` needs a database the new server has really used. */
import { Database } from 'bun:sqlite'
import path from 'node:path'
import { cases } from '../cases/index'
import { FIXTURE_USERS } from '../fixtures/users'
import { socketCases } from '../sockets/index'
import { capture, loginActors, runGroups, runSetup, saveCaptures, type RunGroup } from './run'
import { startServers, type ServerDirs, type ServerHandle } from './servers'
import { runSocketCase } from './sockets'
import { isSocketCase, type ContractRequest, type SocketCase } from './types'

/** Would this request delete a library, item or user of the fixture, or the API key the cases use? */
const deletesFixture = (r: ContractRequest) => (r.method === 'DELETE' && /^\/api\/(libraries|items|users|api-keys)\/[^/]+$/.test(r.path.split('?')[0]!)) || /^\/api\/items\/batch\/delete/.test(r.path)

/** Takes the only folder of the fixture's book library away, and with it every book. */
const REMOVES_ITEMS = 'libraries: update, remove a folder and its items'

const isRestore = (g: RunGroup) => g.cases.some((c) => !isSocketCase(c) && c.path.endsWith('/apply'))
const deletes = (g: RunGroup) => g.cases.some((c) => !isSocketCase(c) && c.method === 'DELETE')

/**
 * The groups to replay, in order: a restore undoes what ran before it, a socket case waits long for an event that cannot come any more,
 * and a deletion leaves less for the others.
 */
export function mutatingGroups(): RunGroup[] {
  const selected = [...cases, ...socketCases].filter((c) => c.mutates && (isSocketCase(c) || !(deletesFixture(c) || c.name === REMOVES_ITEMS)))
  const rank = (g: RunGroup) => (isRestore(g) ? 0 : isSocketCase(g.cases[0]!) ? 1 : deletes(g) ? 3 : 2)
  return runGroups(selected).sort((a, b) => rank(a) - rank(b))
}

/** What became of a case: a status below 400 (or a socket case that received every event it waits for) is a success. */
export interface Outcome {
  ok: boolean
  /** Tables that changed while it ran, without its `setup`. */
  wrote: string[]
  what: string
}
export type Outcomes = Map<string, Outcome>

/** Longer than the slowest event takes (the watcher waits before it scans); an event that another case has made impossible must not cost 30 s. */
const WAIT_MS = 15_000
const impatient = (c: SocketCase): SocketCase => ({ ...c, steps: c.steps.map((s) => ('waitFor' in s ? { ...s, timeoutMs: Math.min(s.timeoutMs ?? 5000, WAIT_MS) } : s)) })

/** The new server's database while it runs: another writer may hold it for a moment. */
function openLive(dirs: Pick<ServerDirs, 'configDir'>) {
  const db = new Database(path.join(dirs.configDir, 'absdatabase.sqlite'), { readonly: true })
  db.run('PRAGMA busy_timeout = 5000')
  return db
}

/** A hash of all rows per table, without `updatedAt` (saving the same values again is no effect) and the time of a user's last request. */
function fingerprint(server: ServerHandle): Map<string, unknown> {
  const db = openLive(server)
  try {
    const tables = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()
    return new Map(tables.map(({ name }) => {
      const rows = db.query<Record<string, unknown>, []>(`SELECT * FROM "${name}"`).all()
      return [name, Bun.hash(JSON.stringify(rows.map((r) => ({ ...r, updatedAt: 0, lastSeen: 0 }))))]
    }))
  } finally {
    db.close()
  }
}

/** Its `setup` only changes settings: sent twice, it writes once. */
const patchesOnly = (c: SocketCase) => (c.setup ?? []).every((r) => r.method === 'PATCH')

async function replayGroup(server: ServerHandle, group: RunGroup, stubOrigin: string, outcomes: Outcomes) {
  const tokens = await loginActors(server, group.actors)
  for (const c of group.cases) {
    let before = fingerprint(server)
    const wrote = () => [...fingerprint(server)].flatMap(([table, hash]) => (before.get(table) === hash ? [] : [table]))
    try {
      if (isSocketCase(c)) {
        if (c.setup && patchesOnly(c)) {
          await runSetup(server, tokens, c.name, c.setup, stubOrigin)
          before = fingerprint(server)
        }
        await runSocketCase(server, tokens, impatient(c), stubOrigin, true)
        outcomes.set(c.name, { ok: true, wrote: wrote(), what: 'socket' })
        continue
      }
      const setup = c.setup ? await runSetup(server, tokens, c.name, c.setup, stubOrigin) : []
      if (c.setup) before = fingerprint(server)
      for (let i = 1; i < (c.repeat ?? 1); i++) await capture(server, tokens, c, stubOrigin, setup)
      const res = await capture(server, tokens, c, stubOrigin, setup)
      outcomes.set(c.name, { ok: res.status < 400, wrote: wrote(), what: String(res.status) })
      if (res.status < 400) saveCaptures(tokens, c, res)
    } catch (err) {
      outcomes.set(c.name, { ok: false, wrote: [], what: String((err as Error).message ?? err) })
    }
  }
}

/** Who may do what: the part of the database every other case depends on. */
function readAccess(dirs: Pick<ServerDirs, 'configDir'>) {
  const db = openLive(dirs)
  try {
    const settings = JSON.parse(db.query<{ value: string }, []>("SELECT value FROM settings WHERE key = 'server-settings'").get()!.value)
    return {
      users: db.query<Record<string, unknown>, []>('SELECT id, username, pash, type, isActive, permissions FROM users ORDER BY id').all(),
      apiKeys: db.query<Record<string, unknown>, []>('SELECT id, isActive, userId FROM apiKeys ORDER BY id').all(),
      auth: Object.fromEntries(Object.entries(settings).filter(([k]) => k.startsWith('auth')))
    }
  } finally {
    db.close()
  }
}
type Access = ReturnType<typeof readAccess>

/** Puts the logins, permissions, sign-in methods and the API key of the fixture back when a case has changed them. */
export function accessKeeper(server: ServerHandle, rootToken: string) {
  const fixture = readAccess(server)
  let known = JSON.stringify(ofFixture(fixture))
  function ofFixture(now: Access) {
    return { users: now.users.filter((u) => fixture.users.some((f) => f.id === u.id)), apiKeys: now.apiKeys.filter((k) => fixture.apiKeys.some((f) => f.id === k.id)), auth: now.auth }
  }
  async function patch(url: string, body: unknown) {
    const res = await fetch(`${server.baseUrl}${url}`, { method: 'PATCH', headers: { authorization: `Bearer ${rootToken}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    if (!res.ok) throw new Error(`restore access: PATCH ${url} answered ${res.status}: ${await res.text()}`)
  }
  return async () => {
    if (JSON.stringify(ofFixture(readAccess(server))) === known) return
    await patch('/api/auth-settings', fixture.auth)
    for (const u of fixture.users) {
      const login = Object.values(FIXTURE_USERS).find((f) => f.username === u.username)
      if (!login) continue
      // The type and permissions of root cannot be changed, by a case neither.
      const rights = u.type === 'root' ? {} : { isActive: !!u.isActive, type: u.type, permissions: JSON.parse(String(u.permissions)) }
      await patch(`/api/users/${u.id}`, { username: login.username, password: login.password, ...rights })
    }
    for (const k of fixture.apiKeys) await patch(`/api/api-keys/${k.id}`, { isActive: !!k.isActive, userId: k.userId })
    known = JSON.stringify(ofFixture(readAccess(server)))
  }
}

/** Runs the groups one after the other on the same data. `start` starts the server with an environment; the groups that need the same one share a start. */
export async function replay(groups: RunGroup[], stubOrigin: string, start: (env: Record<string, string>) => Promise<ServerHandle>, stop: (server: ServerHandle) => Promise<unknown>): Promise<Outcomes> {
  const outcomes: Outcomes = new Map()
  const byEnv = Map.groupBy(groups, (g) => JSON.stringify(g.env ?? {}))
  for (const [env, inEnv] of byEnv) {
    // Many logins in a row from one address; no case of these groups is about the limit.
    const server = await start({ RATE_LIMIT_AUTH_MAX: '0', ...JSON.parse(env) })
    const { root } = await loginActors(server, new Set(['root']))
    const restoreAccess = accessKeeper(server, root!)
    for (const g of inEnv) {
      await replayGroup(server, g, stubOrigin, outcomes)
      await restoreAccess()
    }
    await stop(server)
  }
  return outcomes
}

/** The outcome of each group on a server of its own, as the suite runs it: what its cases must answer. Two servers at a time. */
export async function freshOutcomes(groups: RunGroup[], stubOrigin: string): Promise<Outcomes> {
  const outcomes: Outcomes = new Map()
  const queue = [...groups]
  const worker = async () => {
    for (let g = queue.shift(); g; g = queue.shift()) {
      const s = await startServers({ area: 'fresh', only: 'next', env: g.env, ownMedia: true })
      try {
        await replayGroup(s.next, g, stubOrigin, outcomes)
      } finally {
        await s.stop()
      }
    }
  }
  await Promise.all([worker(), worker()])
  return outcomes
}
