/**
 * Is it safe to go back to legacy 2.38.0 after the new server has used a database? `bun contract/src/rollback.ts` exits 0 when it is.
 * With CONTRACT_NEXT_IMAGE and CONTRACT_LEGACY_IMAGE it checks the shipped images, else the source trees.
 *
 * Every step compares a full dump of the database with the one before it: no row may be gone or changed, except what the
 * starting server writes itself (`OWN_WRITES`, each with its reason). See README, "Rollback check".
 */
import { Database } from 'bun:sqlite'
import { cpSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { cases } from '../cases/index'
import { FIXTURE_USERS } from '../fixtures/users'
import { socketCases } from '../sockets/index'
import { startStubServer } from '../stubs/index'
import { compareResponses } from './compare'
import { capture, loginActors, runGroups, runSetup, saveCaptures, type RunGroup, type Tokens } from './run'
import { copyFixture, copyMedia, createRun, rewriteBuildRoots, type ServerDirs, type ServerHandle } from './servers'
import { runSocketCase } from './sockets'
import { isSocketCase, type AnyCase, type Captured, type ContractCase, type ContractRequest, type SocketCase } from './types'

type Row = Record<string, unknown>
/** Per table its rows, by primary key. */
export type Dump = Record<string, Map<string, Row>>
export interface RowChange {
  table: string
  key: string
  /** Missing when the whole row is gone. */
  column?: string
  before: unknown
  after?: unknown
}

/** Every row of every table; the query planner's statistics are not data. */
export function dumpDb(db: Database): Dump {
  const tables = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()
  return Object.fromEntries(
    tables.map(({ name }) => {
      const key = db.query<{ name: string }, [string]>('SELECT name FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk').all(name).map((c) => c.name)
      const rows = db.query<Row, []>(`SELECT rowid AS "rowid ", * FROM "${name}"`).all()
      return [name, new Map(rows.map(({ 'rowid ': rowid, ...row }) => [key.length ? key.map((k) => row[k]).join(' ') : String(rowid), row]))]
    })
  )
}

/** Rows of `before` that are gone or differ in `after`. New rows are not a loss. */
export function lostOrChanged(before: Dump, after: Dump): RowChange[] {
  return Object.entries(before).flatMap(([table, rows]) =>
    [...rows].flatMap(([key, row]): RowChange[] => {
      const now = after[table]?.get(key)
      if (!now) return [{ table, key, before: row }]
      return Object.keys(row).flatMap((column) => (Object.is(row[column], now[column]) ? [] : [{ table, key, column, before: row[column], after: now[column] }]))
    })
  )
}

/** Do the two `server-settings` values differ in nothing but these keys? */
function settingsDifferOnlyIn(c: RowChange, keys: string[]): boolean {
  if (c.table !== 'settings' || c.key !== 'server-settings' || c.column !== 'value') return false
  const rest = (value: unknown) => JSON.stringify({ ...jsonObject(value), ...Object.fromEntries(keys.map((k) => [k, null])) })
  return rest(c.before) === rest(c.after)
}

/** What a server writes by itself when it starts, or when somebody logs in. Anything else is a lost change. */
const OWN_WRITES: { reason: string; is: (c: RowChange) => boolean }[] = [
  { reason: 'each server records its own version (checked on its own)', is: (c) => c.table === 'migrationsMeta' && c.column === 'value' },
  // `authOpenIDButtonText`: legacy stores its default text for an empty one, also in its own databases (ServerSettings.js:166).
  { reason: 'the version inside the server settings, and the default button text', is: (c) => (c.table === 'settings' && c.key === 'server-settings' && c.column === 'updatedAt') || settingsDifferOnlyIn(c, ['version', 'authOpenIDButtonText']) },
  { reason: 'the time of the last request of a user', is: (c) => c.table === 'users' && (c.column === 'lastSeen' || c.column === 'updatedAt') }
]

/** A JSON column as an object, to name the keys that differ (and not print the others, the token secret among them). */
function jsonObject(value: unknown): Row | undefined {
  if (typeof value !== 'string' || !value.startsWith('{')) return undefined
  try {
    return JSON.parse(value)
  } catch {
    return undefined
  }
}

const FIXTURE_ROWS = ['libraries', 'libraryItems', 'users'] as const
const SETTING = 'homeBookshelfView'

let problems = 0
function check(ok: boolean, what: string, detail?: unknown) {
  if (!ok) problems++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what} (${Math.round(performance.now() / 1000)} s)`)
  if (!ok && detail !== undefined) console.log(typeof detail === 'string' ? detail : JSON.stringify(detail, null, 2))
}

function checkRows(what: string, before: Dump, after: Dump, expected: (c: RowChange) => boolean = () => false) {
  const lost = lostOrChanged(before, after).filter((c) => !expected(c) && !OWN_WRITES.some((o) => o.is(c)))
  const short = (v: unknown) => String(typeof v === 'object' ? JSON.stringify(v) : v).slice(0, 160)
  const line = (c: RowChange) => {
    const [a, b] = [jsonObject(c.before), jsonObject(c.after)]
    const parts = a && b ? Object.keys({ ...a, ...b }).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])).map((k) => `${k}: ${short(a[k])} -> ${short(b[k])}`) : [`${short(c.before)} -> ${short(c.after)}`]
    return `  ${c.table} ${c.key} ${c.column ?? 'ROW GONE'}: ${parts.join(', ')}`
  }
  const rows = Object.values(before).reduce((n, t) => n + t.size, 0)
  check(lost.length === 0, `${what}: none of ${rows} rows lost or changed`, lost.slice(0, 40).map(line).join('\n'))
}

function checkVersions(what: string, dump: Dump, version: string, maxVersion: string) {
  const meta = Object.fromEntries([...dump.migrationsMeta!.values()].map((r) => [r.key, r.value]))
  check(meta.version === version && meta.maxVersion === maxVersion, `${what}: migrationsMeta version ${version}, maxVersion ${maxVersion}`, meta)
}

let run: ReturnType<typeof createRun>
let dumps = 0

/** Reads a copy (with its `-wal`), so the check itself never merges or changes anything. Only for a server that is stopped. */
function dumpOf(dirs: ServerDirs, what: string): Dump {
  const dir = path.join(run.tmpRoot, `dump-${++dumps}`)
  mkdirSync(dir)
  for (const f of readdirSync(dirs.configDir)) if (f.startsWith('absdatabase.sqlite')) cpSync(path.join(dirs.configDir, f), path.join(dir, f))
  const db = new Database(path.join(dir, 'absdatabase.sqlite'))
  try {
    const bad = [...db.query<Row, []>('PRAGMA integrity_check').all().filter((r) => r.integrity_check !== 'ok'), ...db.query<Row, []>('PRAGMA foreign_key_check').all()]
    check(bad.length === 0, `${what}: the database is sound`, bad.slice(0, 10))
    return dumpDb(db)
  } finally {
    db.close()
  }
}

function newData(name: string): { dir: string; dirs: ServerDirs } {
  const dir = path.join(run.tmpRoot, name)
  const mediaDir = path.join(dir, 'media')
  copyMedia(mediaDir)
  return { dir, dirs: copyFixture(dir, mediaDir) }
}

function copyData(from: { dir: string; dirs: ServerDirs }, name: string): { dir: string; dirs: ServerDirs } {
  const dir = path.join(run.tmpRoot, name)
  cpSync(from.dir, dir, { recursive: true, preserveTimestamps: true })
  const dirs: ServerDirs = { configDir: path.join(dir, 'config'), metadataDir: path.join(dir, 'metadata'), mediaDir: path.join(dir, 'media') }
  rewriteBuildRoots(path.join(dirs.configDir, 'absdatabase.sqlite'), { [from.dirs.configDir]: dirs.configDir, [from.dirs.metadataDir]: dirs.metadataDir, [from.dirs.mediaDir]: dirs.mediaDir })
  return { dir, dirs }
}

async function api(server: ServerHandle, token: string, method: string, url: string, body?: unknown) {
  const res = await fetch(`${server.baseUrl}${url}`, { method, headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) })
  if (!res.ok) throw new Error(`${server.name}: ${method} ${url} answered ${res.status}: ${await res.text()}`)
  const text = await res.text()
  return text.startsWith('{') ? JSON.parse(text) : text
}

/** Would this request delete a library, item or user of the fixture, or the API key the read-only cases use? */
const deletesFixture = (r: ContractRequest) => (r.method === 'DELETE' && /^\/api\/(libraries|items|users|api-keys)\/[^/]+$/.test(r.path.split('?')[0]!)) || /^\/api\/items\/batch\/delete/.test(r.path)

/** Takes the only folder of the fixture's book library away, and with it every book. */
const REMOVES_ITEMS = 'libraries: update, remove a folder and its items'

/** An event that comes at all comes soon; the ones that no longer can (another case took their file away) must not cost 30 s each. */
const impatient = (c: SocketCase): SocketCase => ({ ...c, steps: c.steps.map((s) => ('waitFor' in s ? { ...s, timeoutMs: 3000 } : s)) })

/** Every mutating case on one server, one group after the other on the same data. Only what they leave in the database matters. */
async function mutate(server: ServerHandle, tokens: Tokens, stubOrigin: string) {
  const selected = [...cases, ...socketCases].filter((c) => c.mutates && (isSocketCase(c) || !(deletesFixture(c) || c.name === REMOVES_ITEMS)))
  // A restore undoes what ran before it, and a deletion leaves less for the others.
  const rank = (g: RunGroup) => (g.cases.some((c) => !isSocketCase(c) && c.path.endsWith('/apply')) ? 0 : g.cases.some((c) => !isSocketCase(c) && c.method === 'DELETE') ? 2 : 1)
  const answers: Record<string, number> = {}
  const count = (what: string) => (answers[what] = (answers[what] ?? 0) + 1)
  for (const group of runGroups(selected).sort((a, b) => rank(a) - rank(b))) {
    for (const c of group.cases) {
      try {
        if (isSocketCase(c)) {
          await runSocketCase(server, tokens, impatient(c), stubOrigin)
          count('socket')
          continue
        }
        const setup = c.setup ? await runSetup(server, tokens, c.name, c.setup, stubOrigin) : []
        const res = await capture(server, tokens, c, stubOrigin, setup)
        count(`${Math.floor(res.status / 100)}xx`)
        if (res.status < 400) saveCaptures(tokens, c, res)
      } catch {
        // Written for a fresh server: after the other cases its setup, or a value it captures, may no longer be there.
        count('not possible any more')
      }
    }
  }
  return { cases: selected.length, answers }
}

/** Every array in one fixed order. */
const sorted = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(sorted).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, sorted(x)])) : v

const jsonBody = (r: Captured): any => {
  try {
    return JSON.parse(new TextDecoder().decode(r.body))
  } catch {
    return undefined
  }
}
const sameRows = (a: any, b: any) => a !== undefined && b !== undefined && JSON.stringify(sorted(a)) === JSON.stringify(sorted(b))

/** Differences between the two servers that say nothing about the database, each recorded in `server/porting/*.md` or none of a server's. */
const KNOWN: { reason: string; is: (c: ContractCase, a: Captured, b: Captured) => boolean }[] = [
  { reason: 'image bytes: the two images have different ffmpeg versions', is: (_, a) => (a.headers['content-type'] ?? '').startsWith('image/') },
  { reason: 'the order of the files in a zip (foundation.md)', is: (_, a) => a.headers['content-type'] === 'application/zip' },
  { reason: 'a random state in the address of the OpenID provider', is: (c, a) => c.path.startsWith('/auth/openid') && a.status === 302 },
  { reason: 'legacy lists the titles of items the user may not open (libraries.md, P2-R21)', is: (c) => /\/stats$/.test(c.path) && (c.as === 'guest' || c.as === 'tagged' || c.as === 'restricted') },
  // The suite itself compares the order exactly, on the fixture.
  { reason: 'the order of rows that compare equal (libraries.md)', is: (_, a, b) => sameRows(jsonBody(a), jsonBody(b)) },
  { reason: 'a page cut from rows without an order (libraries.md)', is: (c, a, b) => /[?&]limit=\d+&page=/.test(c.path) && !/[?&]sort=/.test(c.path) && jsonBody(a)?.total === jsonBody(b)?.total && jsonBody(a)?.results?.length === jsonBody(b)?.results?.length }
]

/**
 * The cases that read, on two servers with a copy each. Not the refused or empty writes among the read-only cases: on data that is
 * no longer the fixture's, some of them do write, a millisecond apart on the two servers.
 */
async function compareReadOnly(legacy: ServerHandle, next: ServerHandle, stubOrigin: string) {
  const group = runGroups([...cases, ...socketCases] as AnyCase[]).find((g) => g.area === 'ro')!
  const reads = group.cases.filter((c): c is ContractCase => !isSocketCase(c) && (c.method === 'GET' || c.method === 'HEAD'))
  const [lt, nt] = [await loginActors(legacy), await loginActors(next)]
  const failed: string[] = []
  const explained = new Map<string, number>()
  for (const c of reads) {
    const [a, b] = await Promise.all([capture(legacy, lt, c, stubOrigin), capture(next, nt, c, stubOrigin)])
    const diffs = compareResponses(a, b, c)
    if (!diffs.length) continue
    const known = a.status === b.status ? KNOWN.find((k) => k.is(c, a, b)) : undefined
    if (known) explained.set(known.reason, (explained.get(known.reason) ?? 0) + 1)
    else failed.push(`  ${c.name}: ${diffs.map((d) => `${d.kind} ${d.path ?? ''} ${JSON.stringify(d.legacy)?.slice(0, 200)} / ${JSON.stringify(d.next)?.slice(0, 200)}`).join('; ')}`)
  }
  check(failed.length === 0, `legacy answers ${reads.length} read-only cases like the new server`, failed.join('\n'))
  for (const [reason, n] of explained) console.log(`     ${n} differ only in: ${reason}`)
}

const itemOf = (dump: Dump, title: string) => [...dump.libraryItems!.values()].find((r) => r.title === title)!

/** Progress, a playlist and a setting, by root; the rows are in the dumps that follow. */
async function write(server: ServerHandle, dump: Dump, currentTime: number) {
  const { root } = await loginActors(server, new Set(['root']))
  const item = itemOf(dump, 'Book Solo')
  await api(server, root!, 'PATCH', `/api/me/progress/${item.id}`, { currentTime, duration: 100, progress: currentTime / 100 })
  await api(server, root!, 'POST', '/api/playlists', { name: `Rollback ${server.name} ${currentTime}`, libraryId: item.libraryId, items: [{ libraryItemId: item.id }] })
  await api(server, root!, 'PATCH', '/api/settings', { [SETTING]: currentTime })
}

function checkWritten(what: string, dump: Dump, name: ServerHandle['name'], currentTime: number) {
  const item = itemOf(dump, 'Book Solo')
  const root = [...dump.users!.values()].find((u) => u.username === FIXTURE_USERS.root!.username)!
  const settings = JSON.parse(String(dump.settings!.get('server-settings')!.value))
  const found = {
    progress: [...dump.mediaProgresses!.values()].some((p) => p.userId === root.id && p.mediaItemId === item.mediaId && p.currentTime === currentTime),
    playlist: [...dump.playlists!.values()].some((p) => p.name === `Rollback ${name} ${currentTime}`),
    setting: settings[SETTING] === currentTime
  }
  check(Object.values(found).every(Boolean), `${what}: the progress, playlist and setting ${name} wrote are there`, found)
}

/** What `write` changes on purpose: root's progress row of that book when there is one, and the setting. */
const written = (dump: Dump) => (c: RowChange) => {
  const root = [...dump.users!.values()].find((u) => u.username === FIXTURE_USERS.root!.username)!
  const progress = c.table === 'mediaProgresses' ? dump.mediaProgresses!.get(c.key) : undefined
  return (!!c.column && !!progress && progress.userId === root.id && progress.mediaItemId === itemOf(dump, 'Book Solo').mediaId) || settingsDifferOnlyIn(c, ['version', 'authOpenIDButtonText', SETTING])
}

async function usedDatabase() {
  console.log('\n== A database the new server has used')
  const a = newData('used')
  const fixture = dumpOf(a.dirs, 'fixture')
  const env = Object.assign({}, ...cases.map((c) => c.env ?? {}).filter((e) => e.SSRF_REQUEST_FILTER_WHITELIST), { RATE_LIMIT_AUTH_MAX: '0' }) as Record<string, string>
  const stub = await startStubServer()
  try {
    let next = await run.start('next', a.dir, a.dirs, { SSRF_REQUEST_FILTER_WHITELIST: env.SSRF_REQUEST_FILTER_WHITELIST!, RATE_LIMIT_AUTH_MAX: '0' })
    const tokens = await loginActors(next)
    const done = await mutate(next, tokens, stub.origin)
    console.log(`     ${done.cases} mutating cases ran:`, JSON.stringify(done.answers))
    // The cases change logins, permissions and the API key. The read-only cases need the fixture's: with more rights, a request they
    // expect to be refused would really delete a book.
    await api(next, tokens.root!, 'PATCH', '/api/auth-settings', { authActiveAuthMethods: ['local'] })
    for (const user of fixture.users!.values()) {
      const login = Object.values(FIXTURE_USERS).find((u) => u.username === user.username)
      if (login && user.type !== 'root') await api(next, tokens.root!, 'PATCH', `/api/users/${user.id}`, { username: login.username, password: login.password, isActive: true, type: user.type, permissions: JSON.parse(String(user.permissions)) })
    }
    const adminId = [...fixture.users!.values()].find((u) => u.username === FIXTURE_USERS.admin!.username)!.id
    for (const id of fixture.apiKeys!.keys()) await api(next, tokens.root!, 'PATCH', `/api/api-keys/${id}`, { isActive: true, userId: adminId })
    const { backups } = await api(next, tokens.root!, 'POST', '/api/backups')
    const backupId = backups.at(-1).id as string
    await run.stopServer(next)
    const used = dumpOf(a.dirs, 'after the new server')
    checkVersions('after the new server', used, '2.39.0', '2.39.0')
    for (const table of FIXTURE_ROWS) check([...fixture[table]!.keys()].every((id) => used[table]!.has(id)), `the cases left every fixture row of ${table}`)
    const touched = Object.keys(fixture).filter((t) => t !== 'migrationsMeta' && (used[t]!.size !== fixture[t]!.size || lostOrChanged(fixture, used).some((c) => c.table === t)))
    const untouched = Object.keys(fixture).filter((t) => t !== 'migrationsMeta' && !touched.includes(t))
    check(untouched.length === 0, 'the cases changed every table', untouched)

    // On two copies: some reads write too (a podcast check, a test notification).
    const pair = await Promise.all((['legacy', 'next'] as const).map((name) => {
      const copy = copyData(a, `copy-${name}`)
      return run.start(name, copy.dir, copy.dirs)
    }))
    await compareReadOnly(pair[0]!, pair[1]!, stub.origin)
    await Promise.all(pair.map(run.stopServer))

    let legacy = await run.start('legacy', a.dir, a.dirs)
    await write(legacy, used, 41)
    await run.stopServer(legacy)
    const back = dumpOf(a.dirs, 'after legacy')
    checkRows('legacy on the new server\'s database', used, back, written(used))
    checkVersions('after legacy', back, '2.38.0', '2.39.0')
    checkWritten('after legacy', back, 'legacy', 41)

    next = await run.start('next', a.dir, a.dirs)
    await run.stopServer(next)
    const again = dumpOf(a.dirs, 'the new server again')
    checkRows('the new server on legacy\'s database', back, again)
    checkVersions('the new server again', again, '2.39.0', '2.39.0')
    checkWritten('the new server again', again, 'legacy', 41)

    legacy = await run.start('legacy', a.dir, a.dirs)
    const { root } = await loginActors(legacy, new Set(['root']))
    await api(legacy, root!, 'GET', `/api/backups/${backupId}/apply`)
    await run.stopServer(legacy)
    const restored = dumpOf(a.dirs, 'legacy after the restore')
    checkRows('legacy restores the new server\'s backup', used, restored)
    check([...restored.playlists!.values()].every((p) => p.name !== 'Rollback legacy 41'), 'the restore took back what was written after the backup')
    checkVersions('legacy after the restore', restored, '2.38.0', '2.39.0')
  } finally {
    await stub.stop()
  }
}

/** A power cut with a write-ahead log that is not merged yet: the other server must find its rows in the `-wal` file. */
async function killedInWalMode() {
  console.log('\n== A write-ahead log left by a killed server')
  const a = newData('wal')
  const file = path.join(a.dirs.configDir, 'absdatabase.sqlite')
  const db = new Database(file)
  db.run('PRAGMA journal_mode = WAL')
  db.close()
  let before = dumpOf(a.dirs, 'fixture')
  for (const [from, to, time] of [['legacy', 'next', 42], ['next', 'legacy', 43]] as const) {
    const writer = await run.start(from, a.dir, a.dirs)
    await write(writer, before, time)
    await run.killServer(writer)
    const wal = statSync(`${file}-wal`, { throwIfNoEntry: false })?.size ?? 0
    check(wal > 0, `${from} killed: ${wal} bytes are still in the -wal file`)
    const killed = dumpOf(a.dirs, `${from} killed`)
    checkRows(`${from} killed`, before, killed, written(before))
    checkWritten(`${from} killed`, killed, from, time)
    await run.stopServer(await run.start(to, a.dir, a.dirs))
    before = dumpOf(a.dirs, `${to} after the killed ${from}`)
    checkRows(`${to} after the killed ${from}`, killed, before)
    checkWritten(`${to} after the killed ${from}`, before, from, time)
  }
}

async function main(): Promise<number> {
  run = createRun('rollback')
  try {
    // Side by side: they share nothing but the images.
    const parts = await Promise.allSettled([usedDatabase(), killedInWalMode()])
    for (const p of parts) if (p.status === 'rejected') check(false, 'the check ran to its end', String(p.reason?.stack ?? p.reason))
  } finally {
    await run.stop()
  }
  console.log(problems ? `\nrollback is NOT safe: ${problems} check(s) failed` : '\nrollback is safe: all checks passed')
  return problems ? 1 : 0
}

if (import.meta.main) process.exit(await main())
