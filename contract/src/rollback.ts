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
import { compareKnown } from './known'
import { freshOutcomes, mutatingGroups, replay, type Outcomes } from './replay'
import { capture, loginActors, runGroups, runSetup, runSocketPair, type RunGroup } from './run'
import { copyFixture, copyMedia, createRun, rewriteBuildRoots, type ServerDirs, type ServerHandle } from './servers'
import { compareTranscripts } from './sockets'
import { isSocketCase, type AnyCase } from './types'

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

/** Legacy stores its default text for an empty button text, also in its own databases (ServerSettings.js:166). Any other change of it is a loss. */
const defaultText = (c: RowChange) => (!jsonObject(c.before)?.authOpenIDButtonText && jsonObject(c.after)?.authOpenIDButtonText === 'Login with OpenId' ? ['authOpenIDButtonText'] : [])

/** What a server writes by itself when it starts, or when somebody logs in. Anything else is a lost change. */
export const OWN_WRITES: { reason: string; is: (c: RowChange) => boolean }[] = [
  { reason: 'each server records its own version (checked on its own)', is: (c) => c.table === 'migrationsMeta' && c.column === 'value' },
  { reason: 'the version inside the server settings, and the default button text', is: (c) => (c.table === 'settings' && c.key === 'server-settings' && c.column === 'updatedAt') || settingsDifferOnlyIn(c, ['version', ...defaultText(c)]) },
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
let copies = 0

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

interface Data {
  dir: string
  dirs: ServerDirs
}

function newData(name: string): Data {
  const dir = path.join(run.tmpRoot, name)
  const mediaDir = path.join(dir, 'media')
  copyMedia(mediaDir)
  return { dir, dirs: copyFixture(dir, mediaDir) }
}

function copyData(from: Data, name: string): Data {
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

/** Stops a server whose data is looked at next: a kill would test something else than the label says. */
async function stopServer(server: ServerHandle) {
  if (!(await run.stopServer(server))) check(false, `${server.name} (${path.basename(path.dirname(server.configDir))}) stops by itself`)
}

/** Refused with the fixture's tags. On changed data they start a job that writes into the audio files, and each server is at another point of it. */
const REALLY_WRITE = ['tools: embed a hidden item (403)', 'tools: encode a hidden item (403)', 'tools: batch embed with a hidden item (403)']
const READS = [...cases, ...socketCases].filter((c) => !c.mutates && !REALLY_WRITE.includes(c.name) && (isSocketCase(c) || ['GET', 'HEAD', 'OPTIONS'].includes(c.method) || c.env || c.setup))

/**
 * The cases that read, on two servers with a copy each. Not the refused writes among the cases that change nothing: on data that is no
 * longer the fixture's, some of them do write. Those with their own `env` or `setup` all run, on one more server start per environment.
 * Answers the cases whose setup both servers refuse in the same way, because another case took its rows away.
 */
async function compareReads(what: string, reads: AnyCase[], from: Data, stubOrigin: string): Promise<AnyCase[]> {
  const impossible: AnyCase[] = []
  const since = Date.now()
  const failed: string[] = []
  const explained = new Map<string, number>()
  for (const [env, groups] of Map.groupBy(runGroups(reads), (g: RunGroup) => JSON.stringify(g.env ?? {}))) {
    const [legacy, next] = await Promise.all((['legacy', 'next'] as const).map((name) => {
      const copy = copyData(from, `${path.basename(from.dir)}-${name}-${++copies}`)
      return run.start(name, copy.dir, copy.dirs, { RATE_LIMIT_AUTH_MAX: '0', ...JSON.parse(env) })
    })) as [ServerHandle, ServerHandle]
    const [lt, nt] = await Promise.all([loginActors(legacy), loginActors(next)])
    for (const c of groups.flatMap((g) => g.cases)) {
      try {
        if (isSocketCase(c)) {
          const diffs = compareTranscripts(...(await runSocketPair(legacy, next, lt, nt, c, stubOrigin)), c)
          if (diffs.length) failed.push(`  ${c.name}: ${JSON.stringify(diffs).slice(0, 400)}`)
          continue
        }
        const [la, nb] = await Promise.allSettled([runSetup(legacy, lt, c.name, c.setup ?? [], stubOrigin), runSetup(next, nt, c.name, c.setup ?? [], stubOrigin)])
        if (la.status === 'rejected' && nb.status === 'rejected' && String(la.reason).replace(/legacy$/, '') === String(nb.reason).replace(/next$/, '')) {
          impossible.push(c)
          continue
        }
        if (la.status === 'rejected') throw la.reason
        if (nb.status === 'rejected') throw nb.reason
        const [a, b] = await Promise.all([capture(legacy, lt, c, stubOrigin, la.value), capture(next, nt, c, stubOrigin, nb.value)])
        const { diffs, reason } = compareKnown(a, b, c, since)
        if (reason) explained.set(reason, (explained.get(reason) ?? 0) + 1)
        if (diffs.length) failed.push(`  ${c.name}: ${diffs.map((d) => `${d.kind} ${d.path ?? ''} ${JSON.stringify(d.legacy)?.slice(0, 200)} / ${JSON.stringify(d.next)?.slice(0, 200)}`).join('; ')}`)
      } catch (err) {
        failed.push(`  ${c.name}: ${(err as Error).message}`)
      }
    }
    await Promise.all([stopServer(legacy), stopServer(next)])
  }
  check(failed.length === 0, `${what}: legacy answers ${reads.length - impossible.length} read-only cases like the new server`, failed.join('\n'))
  for (const [reason, n] of explained) console.log(`     ${n} differ only in: ${reason}`)
  return impossible
}

/** "Book Solo" of the fixture, by id: a case may have renamed it. */
const bookOf = (dump: Dump) => dump.libraryItems!.get('9275ed7d-aa96-41ba-a0dd-f71f665031c8')!

/** Progress, a playlist and a setting, by root; the rows are in the dumps that follow. */
async function write(server: ServerHandle, dump: Dump, currentTime: number) {
  const { root } = await loginActors(server, new Set(['root']))
  const item = bookOf(dump)
  await api(server, root!, 'PATCH', `/api/me/progress/${item.id}`, { currentTime, duration: 100, progress: currentTime / 100 })
  await api(server, root!, 'POST', '/api/playlists', { name: `Rollback ${server.name} ${currentTime}`, libraryId: item.libraryId, items: [{ libraryItemId: item.id }] })
  await api(server, root!, 'PATCH', '/api/settings', { [SETTING]: currentTime })
}

function checkWritten(what: string, dump: Dump, name: ServerHandle['name'], currentTime: number) {
  const item = bookOf(dump)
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
  return (!!c.column && !!progress && progress.userId === root.id && progress.mediaItemId === bookOf(dump).mediaId) || settingsDifferOnlyIn(c, ['version', SETTING, ...defaultText(c)])
}

/** Cases that answer 5xx when another case has taken their rows away, as legacy does then. */
const ERRORS_WITHOUT_ITS_ROWS: Record<string, string> = {
  'sessions: local, new podcast episode session': 'the episode is gone: the answer of the case "sessions: local, podcast without that episode (500)"'
}

/** Runs the groups on a new copy of the fixture and makes a backup there. */
async function useDatabase(n: number, groups: RunGroup[], stubOrigin: string) {
  const data = newData(`db${n}`)
  const outcomes = await replay(groups, stubOrigin, (env) => run.start('next', data.dir, data.dirs, env), stopServer)
  const next = await run.start('next', data.dir, data.dirs)
  const { root } = await loginActors(next, new Set(['root']))
  const { backups } = await api(next, root!, 'POST', '/api/backups')
  await stopServer(next)
  return { data, outcomes, backupId: backups.at(-1).id as string }
}

/** Legacy opens the database and writes, the new server opens it again, legacy restores the new server's backup. */
async function goBack(n: number, { dir, dirs }: Data, backupId: string, fixture: Dump, used: Dump) {
  checkVersions(`db ${n}, after the new server`, used, '2.39.0', '2.39.0')
  for (const table of FIXTURE_ROWS) check([...fixture[table]!.keys()].every((id) => used[table]!.has(id)), `db ${n}: the cases left every fixture row of ${table}`)

  let legacy = await run.start('legacy', dir, dirs)
  await write(legacy, used, 41)
  await stopServer(legacy)
  const back = dumpOf(dirs, `db ${n}, after legacy`)
  checkRows(`db ${n}, legacy on the new server's database`, used, back, written(used))
  checkVersions(`db ${n}, after legacy`, back, '2.38.0', '2.39.0')
  checkWritten(`db ${n}, after legacy`, back, 'legacy', 41)

  await stopServer(await run.start('next', dir, dirs))
  const again = dumpOf(dirs, `db ${n}, the new server again`)
  checkRows(`db ${n}, the new server on legacy's database`, back, again)
  checkVersions(`db ${n}, the new server again`, again, '2.39.0', '2.39.0')
  checkWritten(`db ${n}, the new server again`, again, 'legacy', 41)

  legacy = await run.start('legacy', dir, dirs)
  const { root } = await loginActors(legacy, new Set(['root']))
  await api(legacy, root!, 'GET', `/api/backups/${backupId}/apply`)
  await stopServer(legacy)
  const restored = dumpOf(dirs, `db ${n}, legacy after the restore`)
  checkRows(`db ${n}, legacy restores the new server's backup`, used, restored)
  check([...restored.playlists!.values()].every((p) => p.name !== 'Rollback legacy 41'), `db ${n}: the restore took back what was written after the backup`)
  checkVersions(`db ${n}, legacy after the restore`, restored, '2.38.0', '2.39.0')
}

/**
 * Every mutating case, in as few databases as they fit in. A case that is refused beside the others but succeeds on a fresh server has not
 * written what legacy must be able to read: its group runs again on the next database, until every such case has succeeded in one.
 */
async function usedDatabases() {
  console.log('\n== Databases the new server has used')
  const stub = await startStubServer()
  try {
    const fixture = dumpOf(newData('fixture').dirs, 'fixture')
    const fresh: Outcomes = new Map()
    let groups = mutatingGroups()
    let reads: AnyCase[] = READS
    let checks: Promise<unknown> = Promise.resolve()
    for (let n = 1; groups.length; n++) {
      const { data, outcomes, backupId } = await useDatabase(n, groups, stub.origin)
      const used = dumpOf(data.dirs, `db ${n}, after the new server`)
      const inThis = groups.flatMap((g) => g.cases)
      const refused = (g: RunGroup) => g.cases.some((c) => !outcomes.get(c.name)!.ok)
      const unknown = groups.filter((g) => refused(g) && g.cases.some((c) => !fresh.has(c.name)))
      const [answers] = await Promise.all([freshOutcomes(unknown, stub.origin), checks])
      for (const [name, outcome] of answers) fresh.set(name, outcome)
      const lost = inThis.filter((c) => !outcomes.get(c.name)!.ok && fresh.get(c.name)!.ok)
      console.log(`     db ${n}: ${inThis.length} cases ran, ${inThis.filter((c) => outcomes.get(c.name)!.ok).length} succeeded, ${lost.length} go to the next database`)
      for (const c of lost) console.log(`       ${c.name}: ${outcomes.get(c.name)!.what.slice(0, 200)}`)
      const crashed = inThis.filter((c) => !(c.name in ERRORS_WITHOUT_ITS_ROWS) && /^5/.test(outcomes.get(c.name)!.what) && !/^5/.test(fresh.get(c.name)!.what))
      check(!crashed.length, `db ${n}: no case answers 5xx that does not on a fresh server`, crashed.map((c) => c.name))
      if (n === 1) {
        const broken = [...fresh].filter(([, o]) => !o.ok && !/^\d+$/.test(o.what))
        check(!broken.length, 'every case can be sent to a fresh server', broken)
        const errors = [...fresh].filter(([, o]) => /^5/.test(o.what))
        console.log(`     ${errors.length} answer 5xx on a fresh server too, as legacy does: ${errors.map(([name]) => name).join('; ')}`)
        const changed = new Set(lostOrChanged(fixture, used).map((c) => c.table))
        const untouched = Object.keys(fixture).filter((t) => t !== 'migrationsMeta' && used[t]!.size === fixture[t]!.size && !changed.has(t))
        check(!untouched.length, 'the cases changed every table', untouched)
      }
      // Beside the next database's cases.
      checks = (async () => {
        if (reads.length) reads = await compareReads(`db ${n}`, reads, data, stub.origin)
        await goBack(n, data, backupId, fixture, used)
      })()
      checks.catch(() => {}) // awaited below; without this a failure meanwhile would end the process
      const next = groups.filter((g) => g.cases.some((c) => lost.includes(c)))
      // The first group of a database meets fresh data, so at least that one must succeed.
      if (next.length === groups.length) {
        check(false, 'every case that succeeds on a fresh server succeeds in one of the databases', lost.map((c) => c.name))
        break
      }
      groups = next
    }
    await checks
    check(!reads.length, 'every read-only case could be compared on one of the databases', reads.map((c) => c.name))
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
    await stopServer(await run.start(to, a.dir, a.dirs))
    before = dumpOf(a.dirs, `${to} after the killed ${from}`)
    checkRows(`${to} after the killed ${from}`, killed, before)
    checkWritten(`${to} after the killed ${from}`, before, from, time)
  }
}

async function main(): Promise<number> {
  run = createRun('rollback')
  try {
    // Side by side: they share nothing but the images.
    const parts = await Promise.allSettled([usedDatabases(), killedInWalMode()])
    for (const p of parts) if (p.status === 'rejected') check(false, 'the check ran to its end', String(p.reason?.stack ?? p.reason))
  } finally {
    await run.stop()
  }
  console.log(problems ? `\nrollback is NOT safe: ${problems} check(s) failed` : '\nrollback is safe: all checks passed')
  return problems ? 1 : 0
}

if (import.meta.main) process.exit(await main())
