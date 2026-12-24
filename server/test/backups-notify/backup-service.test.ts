import { Database } from 'bun:sqlite'
import { expect, spyOn, test } from 'bun:test'
import { ZipArchive } from 'archiver'
import { jwtVerify } from 'jose'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { buffer } from 'node:stream/consumers'
import type { BackupJSON } from '../../src/backups-notify/backup'
import { BackupService } from '../../src/backups-notify/backup-service'
import { snapshotDb } from '../../src/backups-notify/db-snapshot'
import StreamZip from '../../src/lib/node-stream-zip.cjs'
import type { CronTask } from '../../src/lib/cron'
import type { UploadedFile } from '../../src/lib/http-types'
import { logger } from '../../src/lib/logger'
import { sanitizeFilename } from '../../src/lib/upload-path'
import type { PortContext } from '../../src/ports/context'
import { CronService } from '../../src/watcher-cron/cron-service'
import { WatcherService } from '../../src/watcher-cron/watcher-service'
import { BASE, FIXTURE_DB, fixtureIdentity, login, logs, makeApp, useTempDir } from '../auth/helpers'
import { writeBackupZip, zip64WithBadDirectory } from '../helpers/backup-zip'
import { damageIndex } from '../helpers/damage-db'
import { dumpDb } from '../helpers/dump-db'
import { recordingPorts } from '../helpers/recording-ports'

useTempDir()

const NOW = new Date(2026, 0, 2, 3, 4, 5)
const ID = '2026-01-02T0304'
const FILE = `${ID}.audiobookshelf`
const details = (id: string, createdAt = 1000, key = 'sqlite') => `${id}\n${key}\n${createdAt}\n2.38.0`

/** Stands in for `lib/cron.ts`'s `schedule`: records every task; `due` runs what is still scheduled, as its timer would. */
function fakeScheduler() {
  const tasks: { expression: string; stopped: boolean; fn: () => unknown }[] = []
  return {
    tasks,
    schedule: (expression: string, fn: () => unknown): CronTask => {
      if (expression === 'bad') throw new Error('bad is a invalid expression for minute')
      const task = { expression, stopped: false, fn }
      tasks.push(task)
      return { start: () => void (task.stopped = false), stop: () => void (task.stopped = true) }
    },
    active: () => tasks.filter((t) => !t.stopped).map((t) => t.expression),
    due: () => Promise.all(tasks.filter((t) => !t.stopped).map((t) => t.fn()))
  }
}

async function setup(opts: { now?: () => Date; env?: Record<string, string>; dbPath?: string; realSchedule?: boolean } = {}) {
  const { ports, calls } = recordingPorts()
  const { app, deps } = await makeApp({ ports, env: opts.env })
  const { configPath, metadataPath } = deps.config
  const backupDir = join(metadataPath, 'backups')
  if (!opts.env?.BACKUP_PATH) {
    // Saved too, so that a backup made here names it: the fixture's folder cannot be made on every machine.
    deps.settings.serverSettings.backupPath = backupDir
    await deps.settings.save()
  }
  const config = { ...deps.config, dbPath: opts.dbPath ?? deps.config.dbPath }
  const scheduler = fakeScheduler()
  const service = new BackupService({ ...deps, config, ports: () => ports, deps: () => deps } as unknown as PortContext, {
    now: opts.now ?? (() => NOW),
    schedule: opts.realSchedule ? undefined : scheduler.schedule
  })
  mkdirSync(join(metadataPath, 'items/li1'), { recursive: true })
  writeFileSync(join(metadataPath, 'items/li1/metadata.json'), '{"title":"T"}')
  mkdirSync(join(metadataPath, 'authors'), { recursive: true })
  writeFileSync(join(metadataPath, 'authors/a1.jpg'), 'jpg')
  return {
    app,
    deps,
    service,
    scheduler,
    ports,
    calls,
    configPath,
    metadataPath,
    backupDir,
    list: () => service.list() as BackupJSON[],
    ids: () => (service.list() as BackupJSON[]).map((b) => b.id),
    notified: () => calls.filter((c) => c.port === 'notifications').map((c) => [c.method, ...c.args]),
    /** What a failed or finished run may not leave behind. */
    snapshots: () => readdirSync(configPath).filter((f) => f.startsWith('absdatabase.') && f !== 'absdatabase.sqlite')
  }
}

const until = async (check: () => boolean, ms = 3000) => {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting')
    await Bun.sleep(1)
  }
}

const errorLines = () => logs.error.mock.calls.map((c) => c[1])
const scheduleLines = () => logs.info.mock.calls.map((c) => c[1] as string).filter((line) => /schedule|Auto Backups/.test(line))

/** Every row of every table, in rowid order. */
function dump(path: string) {
  const db = new Database(path, { readonly: true })
  try {
    const tables = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all()
    return Object.fromEntries(tables.map(({ name }) => [name, db.query(`SELECT * FROM "${name}" ORDER BY rowid`).all()]))
  } finally {
    db.close()
  }
}

test('start creates the folder and loads backups', async () => {
  const { service, backupDir, list } = await setup()
  expect(existsSync(backupDir)).toBe(false)
  await service.start()
  expect(existsSync(backupDir)).toBe(true)
  expect(list()).toEqual([])

  const file = (name: string) => join(backupDir, `${name}.audiobookshelf`)
  await writeBackupZip(file('a'), { 'absdatabase.sqlite': 'db', details: details('a') })
  await writeBackupZip(file('b'), { 'absdatabase.sqlite': 'db', details: details('b') })
  await writeBackupZip(file('c-same-id'), { details: details('a') })
  await writeBackupZip(file('no-details'), { 'absdatabase.sqlite': 'db' })
  await writeBackupZip(file('big-details'), { details: 'x'.repeat(2 * 1024 * 1024) })
  await writeBackupZip(file('truncated'), { details: details('t') })
  truncateSync(file('truncated'), 60)
  writeFileSync(join(backupDir, 'other.zip'), 'not looked at')
  await service.start()

  expect(list().map((b) => [b.id, b.fullPath, b.fileSize])).toEqual(['a', 'b'].map((id) => [id, file(id), readFileSync(file(id)).length]))
  expect(errorLines().sort()).toEqual([
    `[BackupManager] Backup "${file('big-details')}" details entry too large (2097152 bytes) - skipping`,
    `[BackupManager] Backup "${file('no-details')}" missing details entry - skipping`,
    `[BackupManager] Failed to unzip backup "${file('truncated')}"`
  ])
  expect(logs.warn.mock.calls.map((c) => c[1])).toEqual(['[BackupManager] Backup already loaded with id a - ignoring'])
  expect(logs.info.mock.calls.map((c) => c[1])).toContain('[BackupManager] 2 Backups Found')
})

test('load lists old unsupported backups with their log line', async () => {
  const { service, backupDir, ids } = await setup()
  mkdirSync(backupDir, { recursive: true })
  await writeBackupZip(join(backupDir, 'pre-sqlite.audiobookshelf'), { details: details('p', 1000, '1') })
  await writeBackupZip(join(backupDir, 'v1.audiobookshelf'), { details: 'v\n1\n1000' })
  await service.start()
  expect(ids().sort()).toEqual(['p', 'v'])
  expect(logs.warn.mock.calls.map((c) => c[1])).toEqual(['[BackupManager] Old unsupported backup was found "pre-sqlite.audiobookshelf" (pre sqlite migration)'])
  expect(errorLines()).toEqual(['[BackupManager] Old unsupported backup was found "v1.audiobookshelf"'])
})

test('start fails when the folder cannot be made', async () => {
  const { service, deps, configPath } = await setup()
  writeFileSync(join(configPath, 'file'), '')
  const path = join(configPath, 'file/backups')
  deps.settings.serverSettings.backupPath = path
  await expect(service.start()).rejects.toThrow(`[BackupManager] Failed to ensure backup directory at "${path}"`)
  expect(errorLines()[0]).toStartWith(`[BackupManager] Failed to ensure backup directory at "${path}": `)
})

test('create writes a legacy-shaped zip', async () => {
  const { service, configPath, backupDir, list, notified, snapshots } = await setup()
  await service.start()
  const result = await service.create()
  expect(result).toEqual({ ok: true, value: service.list() })
  const [backup] = list()
  expect(backup).toMatchObject({ id: ID, key: 'sqlite', fullPath: join(backupDir, FILE), createdAt: NOW.getTime(), fileSize: readFileSync(join(backupDir, FILE)).length })
  expect(readdirSync(backupDir)).toEqual([FILE])
  expect(snapshots()).toEqual([])
  expect(notified()).toEqual([['onBackupCompleted', backup, 1, false]])

  const zip = new StreamZip.async({ file: backup!.fullPath })
  const extracted = join(configPath, 'extracted.sqlite')
  try {
    const files = Object.entries(await zip.entries()).filter(([, e]) => !e.isDirectory)
    expect(files.map(([name]) => name).sort()).toEqual(['absdatabase.sqlite', 'details', 'metadata-authors/a1.jpg', 'metadata-items/li1/metadata.json'])
    expect((await zip.entryData('details')).toString()).toBe([ID, 'sqlite', NOW.getTime(), backup!.serverVersion].join('\n'))
    expect((await zip.entryData('metadata-items/li1/metadata.json')).toString()).toBe('{"title":"T"}')
    await zip.extract('absdatabase.sqlite', extracted)
  } finally {
    await zip.close()
  }
  expect(dump(extracted)).toEqual(dump(join(configPath, 'absdatabase.sqlite')))

  // The new file is found again by a restart.
  const before = service.list()
  await service.start()
  expect(service.list()).toEqual(before)
})

test('create keeps hidden files and names with glob characters', async () => {
  const { service, metadataPath, list } = await setup()
  const names = ['li1/!x (y).json', 'li1/.hidden/a.txt', 'li1/a[1] {b}.txt', 'li1/metadata.json', 'li1/é#+@.txt']
  for (const name of names) {
    mkdirSync(join(metadataPath, 'items', name, '..'), { recursive: true })
    writeFileSync(join(metadataPath, 'items', name), 'x')
  }
  await service.start()
  expect((await service.create()).ok).toBe(true)
  const zip = new StreamZip.async({ file: list()[0]!.fullPath })
  try {
    const files = Object.entries(await zip.entries()).filter(([name, e]) => !e.isDirectory && name.startsWith('metadata-items/'))
    expect(files.map(([name]) => name.slice('metadata-items/'.length)).sort()).toEqual(names)
  } finally {
    await zip.close()
  }
})

test('the metadata folders may be missing or empty', async () => {
  const { service, metadataPath, ids } = await setup()
  rmSync(join(metadataPath, 'items'), { recursive: true })
  rmSync(join(metadataPath, 'authors'), { recursive: true })
  await service.start()
  expect(await service.runBackup()).toBe(true)
  expect(ids()).toEqual([ID])
})

test('create twice in one minute keeps one entry, also when both run at once', async () => {
  const { service, backupDir, ids, notified, snapshots } = await setup()
  await service.start()
  expect(await service.runBackup()).toBe(true)
  expect(await Promise.all([service.runBackup(), service.runBackup()])).toEqual([true, true])
  expect(ids()).toEqual([ID])
  expect(readdirSync(backupDir)).toEqual([FILE])
  expect(snapshots()).toEqual([])
  expect(notified().map(([, , count]) => count)).toEqual([1, 1, 1])
  const zip = new StreamZip.async({ file: join(backupDir, FILE) })
  expect(Object.keys(await zip.entries())).toContain('absdatabase.sqlite')
  await zip.close()
})

test('backupsToKeep removes the oldest', async () => {
  const { service, deps, backupDir, ids, notified } = await setup()
  deps.settings.serverSettings.backupsToKeep = 1
  mkdirSync(backupDir, { recursive: true })
  await writeBackupZip(join(backupDir, 'old.audiobookshelf'), { details: details('old') })
  await service.start()
  expect(ids()).toEqual(['old'])
  expect(await service.runBackup()).toBe(true)
  expect(ids()).toEqual([ID])
  expect(readdirSync(backupDir)).toEqual([FILE])
  expect(notified()).toEqual([['onBackupCompleted', service.list()[0], 1, true]])
})

/** A backup already in the folder under the id the next run gets: a failing run must leave it alone. */
async function withExisting(s: Awaited<ReturnType<typeof setup>>) {
  mkdirSync(s.backupDir, { recursive: true })
  const path = join(s.backupDir, FILE)
  await writeBackupZip(path, { 'absdatabase.sqlite': 'db', details: details(ID) })
  await s.service.start()
  const bytes = readFileSync(path)
  const listed = s.service.list()
  return () => {
    expect(readdirSync(s.backupDir)).toEqual([FILE])
    expect(readFileSync(path).equals(bytes)).toBe(true)
    expect(s.service.list()).toEqual(listed)
    expect(s.snapshots()).toEqual([])
  }
}

test('maxBackupSize aborts: no partial file, an existing backup untouched', async () => {
  const s = await setup()
  s.deps.settings.serverSettings.maxBackupSize = 0.001 // GB
  writeFileSync(join(s.metadataPath, 'items/li1/big.bin'), Buffer.alloc(2_000_000, 1))
  await s.service.start()
  expect(await s.service.create()).toEqual({ ok: false, status: 500 })
  expect(readdirSync(s.backupDir)).toEqual([])
  expect(s.service.list()).toEqual([])
  expect(s.notified()).toEqual([['onBackupFailed', 'Backup too large']])
  expect(errorLines()[0]).toStartWith('[BackupManager] Archiver is too large - aborting to prevent endless loop, Bytes Processed: ')

  const unchanged = await withExisting(s)
  expect(await s.service.runBackup()).toBe(false)
  unchanged()
})

test('a create that fails while zipping leaves no partial file, an existing backup untouched, and the next one works', async () => {
  const s = await setup()
  const unchanged = await withExisting(s)
  // A named pipe is an entry archiver refuses, for root too.
  const pipe = join(s.metadataPath, 'items/li1/pipe')
  expect(Bun.spawnSync(['mkfifo', pipe]).exitCode).toBe(0)
  expect(await s.service.create()).toEqual({ ok: false, status: 500 })
  expect(s.notified()).toEqual([['onBackupFailed', expect.any(String)]])
  rmSync(pipe)
  unchanged()
  expect(await s.service.runBackup()).toBe(true)
})

test('snapshot failure → onBackupFailed(message)', async () => {
  const s = await setup({ dbPath: join(import.meta.dir, 'backup-service.test.ts') })
  const unchanged = await withExisting(s)
  expect(await s.service.create()).toEqual({ ok: false, status: 500 })
  expect(s.notified()).toEqual([['onBackupFailed', 'file is not a database']])
  expect(errorLines()).toEqual(['[BackupManager] Failed to backup sqlite db'])
  unchanged()
})

test('a failing notification does not fail the backup', async () => {
  const s = await setup()
  await s.service.start()
  spyOn((s.service as unknown as { ctx: PortContext }).ctx.ports().notifications, 'onBackupCompleted').mockRejectedValue(new Error('no settings'))
  expect(await s.service.runBackup()).toBe(true)
  await Bun.sleep(5)
  expect(errorLines()).toEqual(['[BackupManager] Failed to send backup notification'])
})

test('stop answers waiting create() calls with 500, leaves the running backup alone and starts no queued one', async () => {
  const { service, backupDir, notified, snapshots } = await setup()
  await service.start()
  const running = service.runBackup()
  const answers = Promise.all([service.create(), service.create()])
  await until(() => snapshots().length === 1)
  await service.stop()
  expect(await answers).toEqual([
    { ok: false, status: 500 },
    { ok: false, status: 500 }
  ])
  expect(await service.create()).toEqual({ ok: false, status: 500 })
  expect(await running).toBe(true)
  expect(readdirSync(backupDir)).toEqual([FILE])
  expect(notified()).toHaveLength(1)
  // Started again, it works again.
  await service.start()
  expect(await service.create()).toMatchObject({ ok: true })
})

test('remove deletes file and entry; an already deleted file still drops the entry; an unknown id does nothing', async () => {
  const { service, backupDir, ids } = await setup()
  mkdirSync(backupDir, { recursive: true })
  for (const id of ['a', 'b', 'c']) await writeBackupZip(join(backupDir, `${id}.audiobookshelf`), { details: details(id) })
  await service.start()
  await service.remove('a')
  expect(readdirSync(backupDir).sort()).toEqual(['b.audiobookshelf', 'c.audiobookshelf'])
  rmSync(join(backupDir, 'b.audiobookshelf'))
  await service.remove('b')
  await service.remove('nope')
  expect(ids()).toEqual(['c'])
  expect(errorLines()).toEqual([])
})

test('filePath answers fullPath or null; backupPath and backupPathEnvSet mirror the setting and BACKUP_PATH', async () => {
  const { service, backupDir } = await setup()
  await service.start()
  await service.runBackup()
  expect(service.filePath(ID)).toBe(join(backupDir, FILE))
  expect(service.filePath('nope')).toBeNull()
  expect([service.backupPath(), service.backupPathEnvSet()]).toEqual([backupDir, false])
  const env = await setup({ env: { BACKUP_PATH: '/env/backups' } })
  expect([env.service.backupPath(), env.service.backupPathEnvSet()]).toEqual(['/env/backups', true])
})

test('updatePath reloads from the new folder', async () => {
  const { service, deps, backupDir, configPath, ids } = await setup()
  const other = join(configPath, 'other')
  for (const [dir, id] of [[backupDir, 'a'], [other, 'b']] as const) {
    mkdirSync(dir, { recursive: true })
    await writeBackupZip(join(dir, `${id}.audiobookshelf`), { details: details(id) })
  }
  await service.start()
  expect(ids()).toEqual(['a'])
  // The route saves the setting first.
  deps.settings.serverSettings.backupPath = other
  await service.updatePath(other)
  expect(ids()).toEqual(['b'])
  expect(logs.info.mock.calls.map((c) => c[1])).toContain(`[BackupManager] Reloading backups with backup path "${other}"`)
})

test('snapshotDb: overwrites a leftover file, times out with legacy\'s message and leaves nothing', async () => {
  const { configPath } = await setup()
  const out = join(configPath, 'absdatabase.x.sqlite')
  writeFileSync(out, 'leftover')
  expect(await snapshotDb(FIXTURE_DB, out)).toBe(out)
  expect(dump(out)).toEqual(dump(FIXTURE_DB))
  expect(errorLines()).toEqual([])
  // Large enough that the worker is inside SQLite when the limit passes: its file may appear only after that.
  const big = join(configPath, 'big.sqlite')
  const db = new Database(big, { create: true })
  db.run('CREATE TABLE t (b)')
  db.run('INSERT INTO t WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 60000) SELECT hex(randomblob(500)) FROM c')
  db.close()
  // The file goes when the worker has closed, on a slow machine long after the limit: wait for that, not for a time.
  const removals = () => logs.info.mock.calls.filter((c) => c[1] === `[BackupManager] Timed out sqlite backup ended, "${out}" removed`).length
  const limits = [0, 1, 20, 50]
  for (const [i, limit] of limits.entries()) {
    await expect(snapshotDb(big, out, limit)).rejects.toThrow('Backup timed out')
    await until(() => removals() === i + 1, 20_000)
    expect(existsSync(out)).toBe(false)
  }
  await Bun.sleep(100) // and no worker makes it again
  expect(existsSync(out)).toBe(false)
  expect(errorLines()).toEqual(limits.map(() => '[BackupManager] Backup sqlite timed out'))
}, 90_000)

/** A started service and `send`: uploads a zip of `content` (or those raw bytes) as `name`. */
async function uploadSetup() {
  const s = await setup()
  await s.service.start()
  const tempFilePath = join(s.metadataPath, 'tmp-1')
  const send = async (name: string, content: Record<string, string> | Uint8Array, mv?: UploadedFile['mv']) => {
    if (content instanceof Uint8Array) writeFileSync(tempFilePath, content)
    else await writeBackupZip(tempFilePath, content)
    const file: UploadedFile = { name, size: 0, mimetype: '', tempFilePath, mv: mv ?? (async (dest) => renameSync(tempFilePath, dest)) }
    return s.service.upload(file)
  }
  return { ...s, send }
}

/** Every file and folder under `root`. */
const tree = (root: string) => (readdirSync(root, { recursive: true }) as string[]).sort()

/** A zip whose `details` entry unpacks to 5 MB while the directory says 10 bytes (sizes in a data descriptor, so no CRC check). */
async function lyingZip() {
  const archive = new ZipArchive({ zlib: { level: 9 } })
  archive.append('db', { name: 'absdatabase.sqlite' })
  archive.append(Buffer.alloc(5_000_000, 'x'), { name: 'details' })
  const [bytes] = await Promise.all([buffer(archive), archive.finalize()])
  bytes.writeUInt32LE(10, bytes.lastIndexOf('details') - 46 + 24)
  return bytes
}

test('upload adds a valid backup and answers the list', async () => {
  const { backupDir, service, list, send } = await uploadSetup()
  const result = await send('my.audiobookshelf', { 'absdatabase.sqlite': 'db', details: details('u', 5000) })
  expect(result).toEqual({ ok: true, value: service.list() })
  const fullPath = join(backupDir, 'my.audiobookshelf')
  expect(list()).toEqual([expect.objectContaining({ id: 'u', key: 'sqlite', backupDirPath: backupDir, fullPath, filename: 'my.audiobookshelf', createdAt: 5000, serverVersion: '2.38.0', fileSize: readFileSync(fullPath).length })])
  expect(readdirSync(backupDir)).toEqual(['my.audiobookshelf'])
})

test('upload name is sanitised into the backup folder', async () => {
  // `configPath` holds the metadata folder: two levels above the backups.
  const { backupDir, configPath, list, send } = await uploadSetup()
  const name = '../../x.audiobookshelf'
  const before = tree(configPath)
  expect(await send(name, { 'absdatabase.sqlite': 'db', details: details('x') })).toMatchObject({ ok: true })
  const { fullPath } = list()[0]!
  expect(fullPath).toBe(join(backupDir, sanitizeFilename(name) as string))
  expect(dirname(fullPath)).toBe(backupDir)
  expect(tree(configPath)).toEqual([...before, 'metadata/backups/....x.audiobookshelf'].sort())
})

const UNREADABLE = { ok: false as const, status: 400, message: 'Failed to read backup file - backup might not be a valid .zip file' }
const TOO_LARGE = { ok: false as const, status: 400, message: 'Invalid backup file - details entry too large' }
const db = { 'absdatabase.sqlite': 'db' }
const REJECTED: [string, () => Record<string, string> | Uint8Array | Promise<Uint8Array>, { ok: false; status: number; message: string }][] = [
  ['not a zip', () => Buffer.from('not a zip'), UNREADABLE],
  ['an empty file', () => Buffer.alloc(0), UNREADABLE],
  ['a zip64 directory outside the file', zip64WithBadDirectory, UNREADABLE],
  ['a malicious entry', () => ({ ...db, details: details('m'), 'metadata-items/../../escape.txt': 'x' }), UNREADABLE],
  ['no database', () => ({ details: details('n') }), { ok: false, status: 500, message: 'Invalid backup with no absdatabase.sqlite file - might be a backup created on an old Audiobookshelf server.' }],
  ['no details', () => db, { ok: false, status: 400, message: 'Invalid backup file - missing details entry' }],
  ['details over 1 MiB', () => ({ ...db, details: 'x'.repeat(1024 * 1024 + 1) }), TOO_LARGE],
  ['details larger than the directory says', lyingZip, UNREADABLE],
  ['no server version', () => ({ ...db, details: 'v\n1\n1000' }), { ok: false, status: 500, message: 'Invalid backup. Might be a backup created before version 2.0.0.' }]
]

test.each(REJECTED)('upload rejects %s: an existing backup of that name keeps its bytes and list entry', async (_what, content, answer) => {
  const { service, backupDir, configPath, send } = await uploadSetup()
  const existing = join(backupDir, 'a.audiobookshelf')
  await writeBackupZip(existing, { ...db, details: details('a') })
  await service.start()
  const [bytes, listed] = [readFileSync(existing), service.list()]
  for (const name of ['a.audiobookshelf', 'new.audiobookshelf']) expect(await send(name, await content())).toEqual(answer)
  expect(readdirSync(backupDir)).toEqual(['a.audiobookshelf'])
  expect(readFileSync(existing).equals(bytes)).toBe(true)
  expect(service.list()).toEqual(listed)
  expect(tree(configPath).filter((f) => f.includes('escape'))).toEqual([])
})

test('upload rejects another extension before anything is written', async () => {
  const { backupDir, send } = await uploadSetup()
  expect(await send('x.zip', { ...db, details: details('x') })).toEqual({ ok: false, status: 500, message: 'Invalid backup file' })
  expect(readdirSync(backupDir)).toEqual([])
  expect(errorLines()).toEqual(['[BackupManager] Invalid backup file uploaded "x.zip"'])
})

test('upload that cannot be moved, or whose name sanitises to nothing: 500, no partial file', async () => {
  const { service, backupDir, send } = await uploadSetup()
  const failed = { ok: false as const, status: 500, message: 'Failed to move backup file into backups directory' }
  const zip = { ...db, details: details('x') }
  // A copy across devices that dies half way.
  expect(await send('x.audiobookshelf', zip, async (dest) => (writeFileSync(dest, 'part'), Promise.reject(new Error('disk full'))))).toEqual(failed)
  expect(await send('con.audiobookshelf', zip)).toEqual(failed)
  expect(readdirSync(backupDir)).toEqual([])
  expect(service.list()).toEqual([])
})

test('same id replaces the listed backup', async () => {
  const { backupDir, list, send } = await uploadSetup()
  await send('one.audiobookshelf', { ...db, details: details('a', 1) })
  await send('b.audiobookshelf', { ...db, details: details('b', 2) })
  await send('two.audiobookshelf', { ...db, details: details('a', 3) })
  expect(list().map((b) => [b.id, b.fullPath, b.createdAt])).toEqual([['a', join(backupDir, 'two.audiobookshelf'), 3], ['b', join(backupDir, 'b.audiobookshelf'), 2]])
  expect(logs.warn.mock.calls.map((c) => c[1])).toEqual(['[BackupManager] Backup already exists with id a - overwriting'])
})

test('an upload over the file of another id drops that entry: removing it would delete the new backup', async () => {
  const { ids, send } = await uploadSetup()
  await send('same.audiobookshelf', { ...db, details: details('old') })
  await send('same.audiobookshelf', { ...db, details: details('new') })
  expect(ids()).toEqual(['new'])
})

test('rejected uploads and bad files in the folder leave no open file', async () => {
  const { service, backupDir, send } = await uploadSetup()
  writeFileSync(join(backupDir, 'bad.audiobookshelf'), 'not a zip')
  const open = () => readdirSync('/dev/fd').length
  const before = open()
  for (let i = 0; i < 20; i++) {
    await send('x.audiobookshelf', Buffer.from('not a zip'))
    await service.start()
  }
  expect(open()).toBeLessThan(before + 10)
})

test.each(['load', 'upload'])('%s: a createdAt that is no date falls back to the file time, so backupsToKeep removes the really oldest backup', async (how) => {
  const { service, deps, backupDir, list, ids, send } = await uploadSetup()
  deps.settings.serverSettings.backupsToKeep = 3
  await writeBackupZip(join(backupDir, 'a.audiobookshelf'), { ...db, details: details('a', 3000) })
  await writeBackupZip(join(backupDir, 'c.audiobookshelf'), { ...db, details: details('c', 1000) })
  const bad = { ...db, details: 'b\nsqlite\nsoon\n2.38.0' }
  const setTime = (path: string) => utimesSync(path, 5, 5)
  if (how === 'load') {
    await writeBackupZip(join(backupDir, 'b.audiobookshelf'), bad)
    setTime(join(backupDir, 'b.audiobookshelf'))
    await service.start()
  } else {
    await service.start()
    await send('b.audiobookshelf', bad, async (dest) => (renameSync(join(deps.config.metadataPath, 'tmp-1'), dest), setTime(dest)))
  }
  expect(list().find((b) => b.id === 'b')).toMatchObject({ createdAt: 5000, datePretty: expect.stringContaining('1970') })
  expect(await service.runBackup()).toBe(true)
  expect(ids()).toEqual(['a', 'b', ID])
  expect(existsSync(join(backupDir, 'c.audiobookshelf'))).toBe(false)
})

test('start removes the temporary files an earlier process left, and nothing else', async () => {
  const { service, backupDir } = await setup()
  mkdirSync(backupDir, { recursive: true })
  const uuid = '0b8f1c9e-3a57-4d21-9c44-1f2e3d4c5b6a'
  const ours = [`${FILE}.tmp`, `upload-${uuid}.tmp`]
  const users = [`my-${FILE}.tmp`, 'holiday.audiobookshelf.tmp', `${FILE}.tmp.bak`, 'upload-notes.tmp', `upload-${uuid}.tmp.txt`, `old-upload-${uuid}.tmp`, 'other.tmp']
  for (const name of [...ours, ...users]) writeFileSync(join(backupDir, name), 'x')
  const folder = `upload-${uuid.replace('0', '1')}.tmp`
  mkdirSync(join(backupDir, folder))
  await service.start()
  expect(readdirSync(backupDir).sort()).toEqual([...users, folder].sort())
  const removed = logs.info.mock.calls.map((c) => String(c[1])).filter((line) => line.includes('leftover'))
  expect(removed.sort()).toEqual(ours.map((name) => `[BackupManager] Removed leftover temporary file "${join(backupDir, name)}"`).sort())
})

const DATE = '2026-12-23 10:00:00.000 +00:00'
const APPLY_TEMP = /^absdatabase-restore-/
const setSetting = (db: Database, key: string, value: unknown) => db.run(`UPDATE settings SET value = json_set(value, '$.${key}', json(?)) WHERE key = 'server-settings'`, [JSON.stringify(value)])

/** A started service with one backup, `r`: the fixture DB after `change`, and `entries`. */
async function applySetup(opts: { change?: (db: Database) => void; entries?: Record<string, string | Uint8Array>; env?: Record<string, string> } = {}) {
  const s = await setup({ env: opts.env })
  const source = join(s.configPath, 'source.sqlite')
  copyFileSync(FIXTURE_DB, source)
  const db = new Database(source)
  setSetting(db, 'backupPath', s.backupDir)
  opts.change?.(db)
  db.close()
  mkdirSync(s.backupDir, { recursive: true })
  const zipPath = join(s.backupDir, 'r.audiobookshelf')
  await writeBackupZip(zipPath, { 'absdatabase.sqlite': readFileSync(source), details: details('r'), ...opts.entries })
  await s.service.start()
  return {
    ...s,
    zipPath,
    /** The backup's database, for a zip a test makes itself. */
    sourceDb: () => readFileSync(source),
    live: () => dumpDb(s.deps.sqlite),
    emits: () => s.calls.filter((c) => c.port === 'realtime' && c.method !== 'usersChanged').map((c) => [c.method, ...c.args]),
    /** Temporary databases left in the config folder. */
    temps: () => readdirSync(s.configPath).filter((f) => APPLY_TEMP.test(f))
  }
}

/** The answer is `answer`, and nothing was touched, left behind or announced. */
async function expectNotApplied(s: Awaited<ReturnType<typeof applySetup>>, answer: unknown) {
  const [before, files] = [s.live(), tree(s.configPath)]
  expect(await s.service.apply('r', 'asker')).toEqual(answer as never)
  expect(s.live()).toEqual(before)
  expect(tree(s.configPath)).toEqual(files)
  expect(s.calls.filter((c) => ['realtime', 'watcher', 'cron'].includes(c.port))).toEqual([])
}

test('apply restores, extracts metadata and emits backup_applied', async () => {
  const s = await setup()
  await s.service.start()
  expect(await s.service.create()).toMatchObject({ ok: true })
  const before = dumpDb(s.deps.sqlite)
  s.deps.settings.serverSettings.language = 'xx'
  await s.deps.settings.save()
  s.deps.sqlite.run('DELETE FROM playlists')
  writeFileSync(join(s.metadataPath, 'items/li1/metadata.json'), 'changed')
  rmSync(join(s.metadataPath, 'authors'), { recursive: true })
  writeFileSync(join(s.metadataPath, 'items/li1/later.jpg'), 'kept')
  s.calls.length = 0

  expect(await s.service.apply(ID, 'asker')).toEqual({ ok: true, value: undefined })
  // What the start-up cleanup removes was gone before the backup was made.
  expect(dumpDb(s.deps.sqlite)).toEqual(before)
  expect(s.deps.settings.serverSettings.language).toBe('en-us')
  expect(readFileSync(join(s.metadataPath, 'items/li1/metadata.json'), 'utf8')).toBe('{"title":"T"}')
  expect(readFileSync(join(s.metadataPath, 'authors/a1.jpg'), 'utf8')).toBe('jpg')
  expect(tree(join(s.metadataPath, 'items'))).toEqual(['li1', 'li1/later.jpg', 'li1/metadata.json'])
  await Bun.sleep(5)
  expect(s.calls.at(-1)).toEqual({ port: 'realtime', method: 'emitter', args: ['backup_applied', undefined, undefined] })
  // The open sockets read their users from the restored database
  expect(s.calls.filter((c) => c.port === 'realtime').map((c) => c.method)).toEqual(['usersChanged', 'emitter'])
  expect(readdirSync(s.configPath).filter((f) => APPLY_TEMP.test(f))).toEqual([])
  expect(errorLines()).toEqual([])
})

test('apply of a zip without absdatabase.sqlite → 500 text', async () => {
  const s = await applySetup()
  await writeBackupZip(s.zipPath, { details: details('r') })
  await expectNotApplied(s, { ok: false, status: 500, message: 'Invalid backup file. Does not include absdatabase.sqlite. This might be from an older Audiobookshelf server.' })
})

test('apply of a pre-2.35 backup → 500 with the SchemaVersionError text, DB dump untouched, temp file removed', async () => {
  const s = await applySetup({ change: (db) => db.run("UPDATE migrationsMeta SET value = '2.30.0' WHERE key = 'version'") })
  await expectNotApplied(s, { ok: false, status: 500, message: expect.stringContaining('older than the minimum supported 2.35.0') })
})

test('apply of an unreadable zip, of one with a ../ entry and of a missing file → 500, nothing touched', async () => {
  const s = await applySetup()
  const unreadable = { ok: false, status: 500, message: 'Failed to read backup file - backup might not be a valid .zip file' }
  await writeBackupZip(s.zipPath, { 'absdatabase.sqlite': s.sourceDb(), details: details('r'), 'metadata-items/../../escape.txt': 'x' })
  await expectNotApplied(s, unreadable)
  writeFileSync(s.zipPath, 'not a zip')
  await expectNotApplied(s, unreadable)
  rmSync(s.zipPath)
  await expectNotApplied(s, unreadable)
  expect(await s.service.apply('nope', 'asker')).toEqual({ ok: false, status: 404 })
})

test('apply of a backup whose database cannot be unpacked or is none → 500, nothing touched', async () => {
  const s = await applySetup()
  // The directory states 10 bytes for the database: the reader never unpacks more.
  const archive = new ZipArchive({ zlib: { level: 9 } })
  archive.append(s.sourceDb(), { name: 'absdatabase.sqlite' })
  const [bytes] = await Promise.all([buffer(archive), archive.finalize()])
  bytes.writeUInt32LE(10, bytes.lastIndexOf('absdatabase.sqlite') - 46 + 24)
  writeFileSync(s.zipPath, bytes)
  await expectNotApplied(s, { ok: false, status: 500, message: 'Failed to extract sqlite db from backup' })
  await writeBackupZip(s.zipPath, { 'absdatabase.sqlite': 'x'.repeat(5000), details: details('r') })
  await expectNotApplied(s, { ok: false, status: 500, message: 'file is not a database' })
  // The contract suite's tiny backup has such a database.
  await writeBackupZip(s.zipPath, { 'absdatabase.sqlite': '', details: details('r') })
  await expectNotApplied(s, { ok: false, status: 500, message: 'The backup database is empty.' })
})

test('apply whose copy fails → 500 with the message, rolled back', async () => {
  const s = await applySetup({
    change: (db) => {
      db.run('CREATE TABLE copy AS SELECT key, value, updatedAt FROM settings')
      db.run('DROP TABLE settings')
      db.run('ALTER TABLE copy RENAME TO settings')
    }
  })
  await expectNotApplied(s, { ok: false, status: 500, message: 'NOT NULL constraint failed: settings.createdAt' })
})

// Below: one test per holder of DB-derived state (brief, step 5).
test('apply 1, settings: they and the log level come from the backup', async () => {
  const s = await applySetup({ change: (db) => (setSetting(db, 'logLevel', 4), setSetting(db, 'sortingPrefixes', ['zz'])) })
  expect(await s.service.apply('r', 'asker')).toMatchObject({ ok: true })
  expect(s.deps.settings.serverSettings).toMatchObject({ logLevel: 4, sortingPrefixes: ['zz'] })
  logs.warn.mockClear()
  logger.warn('below the level')
  expect(logs.warn).not.toHaveBeenCalled()
})

test('apply 1, settings: reloaded before anything a request could come between', async () => {
  const s = await applySetup({ change: (db) => setSetting(db, 'language', 'restored'), entries: { 'metadata-items/li9/cover.jpg': 'x' } })
  // The first macrotask that sees the restored rows must see the restored settings too.
  let seen: string | undefined
  const poll = setInterval(() => {
    const row = s.deps.sqlite.query<{ language: string }, []>("SELECT json_extract(value, '$.language') AS language FROM settings WHERE key = 'server-settings'").get()!
    if (row.language === 'restored') seen ??= s.deps.settings.serverSettings.language
  }, 0)
  await s.service.apply('r', 'asker')
  await Bun.sleep(5)
  clearInterval(poll)
  expect(seen).toBe('restored')
})

test('apply 2, start-up cleanup: expired sessions, short playback sessions and orphans of the backup are gone', async () => {
  const s = await applySetup({
    change: (db) => {
      const user = db.query<{ id: string }, []>('SELECT id FROM users LIMIT 1').get()!.id
      const library = db.query<{ id: string }, []>('SELECT id FROM libraries LIMIT 1').get()!.id
      db.run("INSERT INTO sessions (id, refreshToken, expiresAt, userId, createdAt, updatedAt) VALUES ('expired', 't', '2020-01-01 00:00:00.000 +00:00', ?, ?, ?)", [user, DATE, DATE])
      db.run("INSERT INTO playbackSessions (id, timeListening, userId, createdAt, updatedAt) VALUES ('short', 2, ?, ?, ?), ('long', 200, ?, ?, ?)", [user, DATE, DATE, user, DATE, DATE])
      db.run("INSERT INTO series (id, name, libraryId, createdAt, updatedAt) VALUES ('empty', 'No books', ?, ?, ?)", [library, DATE, DATE])
    }
  })
  expect(await s.service.apply('r', 'asker')).toMatchObject({ ok: true })
  const has = (table: string, id: string) => !!s.deps.sqlite.query(`SELECT 1 FROM ${table} WHERE id = ?`).get(id)
  expect([has('sessions', 'expired'), has('playbackSessions', 'short'), has('playbackSessions', 'long'), has('series', 'empty')]).toEqual([false, false, true, false])
})

test('apply 3 and 4, OIDC client and image cache: reset and emptied; the audio files an encode or embed keeps in the item cache stay', async () => {
  const s = await applySetup()
  const reset = spyOn(s.deps.areas.usersAuth.oidc, 'reset')
  const cached = join(s.metadataPath, 'cache/covers/old.webp')
  mkdirSync(dirname(cached), { recursive: true })
  writeFileSync(cached, 'x')
  const image = join(s.metadataPath, 'cache/images/old.webp')
  const original = join(s.metadataPath, 'cache/items/li1/01.mp3')
  for (const path of [image, original]) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, 'x')
  }
  expect(await s.service.apply('r', 'asker')).toMatchObject({ ok: true })
  expect([existsSync(image), existsSync(dirname(image)), existsSync(original)]).toEqual([false, true, true])
  expect(reset).toHaveBeenCalledTimes(1)
  expect(existsSync(cached)).toBe(false)
  expect(existsSync(dirname(cached))).toBe(true)
})

test('apply 6, backup schedule: read again, from the restored settings', async () => {
  const s = await applySetup({ change: (db) => setSetting(db, 'backupSchedule', '1 2 * * *') })
  const seen: unknown[] = []
  spyOn(s.service, 'updateCronSchedule').mockImplementation(() => void seen.push(s.deps.settings.serverSettings.backupSchedule))
  expect(await s.service.apply('r', 'asker')).toMatchObject({ ok: true })
  expect(seen).toEqual(['1 2 * * *'])
})

test('apply 7, watcher: every library from before is removed, every restored one added', async () => {
  const s = await applySetup({ change: (db) => db.run("UPDATE libraries SET name = 'restored ' || name") })
  s.deps.sqlite.run("INSERT INTO libraries (id, name, displayOrder, createdAt, updatedAt) VALUES ('live-only', 'Live', 99, ?, ?)", [DATE, DATE])
  const before = await s.deps.libraries.getAllWithFolders()
  expect(await s.service.apply('r', 'asker')).toMatchObject({ ok: true })
  const after = await s.deps.libraries.getAllWithFolders()
  expect(after).toHaveLength(before.length - 1)
  expect(s.calls.filter((c) => c.port === 'watcher').map((c) => [c.method, c.args[0]])).toEqual([...before.map((l) => ['removeLibrary', l]), ...after.map((l) => ['addLibrary', l])])
})

test('apply 8, filter data: dropped', async () => {
  const s = await applySetup()
  const { id } = (await s.deps.libraries.getAllWithFolders())[0]!
  s.deps.filterData.set(id, { tags: ['old'] } as never)
  expect(await s.service.apply('r', 'asker')).toMatchObject({ ok: true })
  expect(s.deps.filterData.get(id)).toBeUndefined()
})

test('apply 9, shares: one the backup lacks is no longer found, one in both is held once', async () => {
  const s = await applySetup()
  s.deps.sqlite.run("INSERT INTO mediaItemShares (id, mediaItemId, mediaItemType, slug, createdAt, updatedAt) VALUES ('s-live', 'm', 'book', 'live-only', ?, ?)", [DATE, DATE])
  await s.deps.shares.reload()
  expect(s.deps.shares.findBySlug('live-only')).not.toBeNull()
  expect(await s.service.apply('r', 'asker')).toMatchObject({ ok: true })
  expect(s.deps.shares.findBySlug('live-only')).toBeNull()
  expect(s.deps.shares.findBySlug('fixture-share')).not.toBeNull()
  expect((s.deps.shares as unknown as { openShares: unknown[] }).openShares).toHaveLength(1)
})

test('apply 10, crons: reloaded once, after the start-up cleanup', async () => {
  const s = await applySetup({ change: (db) => db.run("INSERT INTO books (id, title, createdAt, updatedAt) VALUES ('orphan', 'O', ?, ?)", [DATE, DATE]) })
  const orphans: unknown[] = []
  spyOn(s.ports.cron, 'reload').mockImplementation(async () => void orphans.push(s.deps.sqlite.query("SELECT id FROM books WHERE id = 'orphan'").all()))
  expect(await s.service.apply('r', 'asker')).toMatchObject({ ok: true })
  expect(orphans).toEqual([[]])
})

test('apply 11, kept as legacy: an open playback session survives the restore', async () => {
  const s = await applySetup()
  const { playbackSessions } = s.deps.areas.playback
  const session = { id: 'open' } as (typeof playbackSessions.sessions)[number]
  playbackSessions.sessions.push(session)
  expect(await s.service.apply('r', 'asker')).toMatchObject({ ok: true })
  expect(playbackSessions.sessions).toEqual([session])
})

test('apply 11, kept as legacy: a token signed before the restore still verifies after it', async () => {
  const s = await applySetup({ change: (db) => setSetting(db, 'tokenSecret', 'another secret') })
  const { userId, secret } = fixtureIdentity()
  const user = (await s.deps.users.getById(userId))!
  const before = await s.deps.tokens.generateAccessToken(user)
  expect(await s.service.apply('r', 'asker')).toMatchObject({ ok: true })
  expect(s.deps.settings.serverSettings.tokenSecret).toBe('another secret')
  expect(await s.deps.tokens.verifyAccessToken(before)).toMatchObject({ id: userId })
  const after = await s.deps.tokens.generateAccessToken(user)
  await jwtVerify(after, new TextEncoder().encode(secret))
})

test('apply writes through no symlink in the metadata folders, and says that the restore is partial', async () => {
  const s = await applySetup({
    change: (db) => setSetting(db, 'language', 'restored'),
    entries: { 'metadata-items/linked/a.txt': 'evil', 'metadata-items/li1/link.txt': 'evil', 'metadata-items/li1/new/b.txt': 'good', 'metadata-authors/linked/sub/c.txt': 'evil', 'metadata-authors/a2.jpg': 'good' }
  })
  const outside = join(s.configPath, 'outside')
  mkdirSync(outside)
  writeFileSync(join(outside, 'file.txt'), 'mine')
  symlinkSync(outside, join(s.metadataPath, 'items/linked'))
  symlinkSync(join(outside, 'file.txt'), join(s.metadataPath, 'items/li1/link.txt'))
  symlinkSync(outside, join(s.metadataPath, 'authors/linked'))
  expect(await s.service.apply('r', 'asker')).toEqual({ ok: false, status: 500, message: 'The backup was only partly restored. The database was restored, but this failed: metadata files (3). See the server logs.' })
  expect(tree(outside)).toEqual(['file.txt'])
  expect(readFileSync(join(outside, 'file.txt'), 'utf8')).toBe('mine')
  expect(readlinkSync(join(s.metadataPath, 'items/li1/link.txt'))).toBe(join(outside, 'file.txt'))
  // Everything else is restored, no temporary file stays, and browsers refresh: the database did change.
  expect(readFileSync(join(s.metadataPath, 'items/li1/new/b.txt'), 'utf8')).toBe('good')
  expect(readFileSync(join(s.metadataPath, 'authors/a2.jpg'), 'utf8')).toBe('good')
  expect(tree(s.metadataPath).filter((f) => f.endsWith('.tmp'))).toEqual([])
  expect(s.deps.settings.serverSettings.language).toBe('restored')
  expect(errorLines()).toHaveLength(3)
  await Bun.sleep(5)
  expect(s.emits()).toEqual([['emitter', 'backup_applied', undefined, expect.any(Function)]])
})

test('the metadata folder itself may be a symlink', async () => {
  const s = await applySetup({ entries: { 'metadata-authors/a2.jpg': 'good' } })
  const elsewhere = join(s.configPath, 'elsewhere')
  renameSync(join(s.metadataPath, 'authors'), elsewhere)
  symlinkSync(elsewhere, join(s.metadataPath, 'authors'))
  expect(await s.service.apply('r', 'asker')).toMatchObject({ ok: true })
  expect(tree(elsewhere)).toEqual(['a1.jpg', 'a2.jpg'])
})

test('a cover that cannot be unpacked keeps the one on disk', async () => {
  const s = await applySetup()
  const archive = new ZipArchive({ zlib: { level: 9 } })
  archive.append(s.sourceDb(), { name: 'absdatabase.sqlite' })
  archive.append('a longer picture', { name: 'metadata-authors/a1.jpg' })
  const [bytes] = await Promise.all([buffer(archive), archive.finalize()])
  bytes.writeUInt32LE(3, bytes.lastIndexOf('metadata-authors/a1.jpg') - 46 + 24)
  writeFileSync(s.zipPath, bytes)
  expect(await s.service.apply('r', 'asker')).toMatchObject({ ok: false, status: 500, message: expect.stringContaining('metadata files (1)') })
  expect(readFileSync(join(s.metadataPath, 'authors/a1.jpg'), 'utf8')).toBe('jpg')
})

test('resets that throw are logged, the others still run, the answer names them', async () => {
  const s = await applySetup()
  spyOn(s.deps.areas.usersAuth.oidc, 'reset').mockImplementation(() => {
    throw new Error('no oidc')
  })
  spyOn(s.ports.watcher, 'addLibrary').mockImplementation(() => {
    throw new Error('no watcher')
  })
  spyOn(s.ports.cron, 'reload').mockRejectedValue(new Error('no cron'))
  const clear = spyOn(s.deps.filterData, 'clear')
  const purge = spyOn(s.deps.areas.items.cache, 'purgeImages')
  expect(await s.service.apply('r', 'asker')).toEqual({ ok: false, status: 500, message: 'The backup was only partly restored. The database was restored, but this failed: OpenID client, library watcher, scheduled tasks. See the server logs.' })
  expect([clear, purge].map((spy) => spy.mock.calls.length)).toEqual([2, 1])
  expect(errorLines()).toHaveLength(3)
  await Bun.sleep(5)
  expect(s.emits()).toHaveLength(1)
})

test('apply waits for a running backup, and an upload and a second apply wait for it', async () => {
  const s = await applySetup()
  const upload: UploadedFile = { name: 'u.audiobookshelf', size: 0, mimetype: '', tempFilePath: '', mv: (dest) => writeBackupZip(dest, { ...db, details: details('u') }) }
  const done: string[] = []
  const order = <T>(name: string, work: Promise<T>) => work.then(() => void done.push(name))
  const all = [order('backup', s.service.runBackup()), order('apply', s.service.apply('r', 'asker')), order('upload', s.service.upload(upload)), order('second apply', s.service.apply('r', 'asker'))]
  await until(() => s.snapshots().length === 1)
  expect(s.temps()).toEqual([])
  await Promise.all(all)
  expect(done).toEqual(['backup', 'apply', 'upload', 'second apply'])
  // Both restores ran.
  await Bun.sleep(5)
  expect(s.emits()).toHaveLength(2)
  expect(s.temps()).toEqual([])
})

test('stop answers an apply that still waits with 500 and never runs it', async () => {
  const s = await applySetup({ change: (db) => setSetting(db, 'language', 'restored') })
  const running = s.service.runBackup()
  const waiting = s.service.apply('r', 'asker')
  await s.service.stop()
  expect(await waiting).toEqual({ ok: false, status: 500 })
  expect(await s.service.apply('r', 'asker')).toEqual({ ok: false, status: 500 })
  await running
  expect(s.deps.settings.serverSettings.language).toBe('en-us')
  expect(s.emits()).toEqual([])
})

test('start removes the temporary databases an earlier process left in the config folder, and nothing else', async () => {
  const { service, configPath } = await setup()
  const uuid = '0b8f1c9e-3a57-4d21-9c44-1f2e3d4c5b6a'
  const ours = [`absdatabase.${ID}.sqlite`, `absdatabase.${ID}.sqlite-journal`, `absdatabase-restore-${uuid}.sqlite`, `absdatabase-restore-${uuid}.sqlite-wal`, `absdatabase-restore-${uuid}.sqlite-shm`]
  const users = ['absdatabase.sqlite-old', 'absdatabase.old.sqlite', 'absdatabase-temp.sqlite', `absdatabase.${ID}.sqlite.bak`, `my-absdatabase.${ID}.sqlite`, 'absdatabase-restore-1.sqlite', `absdatabase-restore-${uuid}.sqlite.bak`]
  const before = readdirSync(configPath)
  const live = readFileSync(join(configPath, 'absdatabase.sqlite'))
  for (const name of [...ours, ...users]) writeFileSync(join(configPath, name), 'x')
  await service.start()
  expect(readdirSync(configPath).sort()).toEqual([...before, ...users].sort())
  expect(readFileSync(join(configPath, 'absdatabase.sqlite')).equals(live)).toBe(true)
})

/** Applies `r` as admin through the route; `events` holds `answer` once the response is handed over, and each event with the users it reaches. */
async function applyByRequest(s: Awaited<ReturnType<typeof applySetup>>) {
  const session = (await (await login(s.app, 'admin', { 'x-return-tokens': 'true' })).json()) as { user: { id: string; accessToken: string } }
  Object.assign(s.ports.backups, { list: () => s.service.list(), apply: (id: string, userId: string) => s.service.apply(id, userId) })
  const events: unknown[] = []
  spyOn(s.ports.realtime, 'emitter').mockImplementation((event, _data, filter) => void events.push([event, ...[session.user.id, 'other'].filter((id) => !filter || filter({ id } as never)).map((id) => (id === 'other' ? id : 'asker'))]))
  const res = await s.app.request(`${BASE}/api/backups/r/apply`, { headers: { authorization: `Bearer ${session.user.accessToken}` } })
  events.push('answer')
  await Bun.sleep(10)
  return { res, events }
}

test('backup_applied goes out after the answer, to everyone', async () => {
  const { res, events } = await applyByRequest(await applySetup())
  expect(res.status).toBe(200)
  expect(events).toEqual(['answer', ['backup_applied', 'asker', 'other']])
})

test('after a partial restore the user who asked gets no backup_applied: a refresh would hide the message', async () => {
  const s = await applySetup()
  spyOn(s.ports.cron, 'reload').mockRejectedValue(new Error('no cron'))
  const { res, events } = await applyByRequest(s)
  expect([res.status, await res.text()]).toEqual([500, expect.stringContaining('only partly restored')])
  expect(events).toEqual(['answer', ['backup_applied', 'other']])
})

const running = (title: string, isFinished = false) => ({ title, isFinished })

test('apply is refused while a task runs, before anything is unpacked', async () => {
  const s = await applySetup()
  const tasks = spyOn(s.ports.tasks, 'tasksJSON').mockReturnValue([running('Scanning "Books"'), running('Old one', true), running('Encoding M4b')])
  await expectNotApplied(s, { ok: false, status: 500, message: 'Backup not applied: these tasks are still running: Scanning "Books", Encoding M4b. Wait for them to finish or cancel them, then try again.' })
  tasks.mockReturnValue([running('Old one', true)])
  expect(await s.service.apply('r', 'asker')).toMatchObject({ ok: true })
})

test('apply is refused when a task starts while the backup is unpacked', async () => {
  const s = await applySetup()
  spyOn(s.ports.tasks, 'tasksJSON').mockReturnValue([running('Scanning "Books"')]).mockReturnValueOnce([])
  await expectNotApplied(s, { ok: false, status: 500, message: expect.stringContaining('Scanning "Books"') })
})

test('apply is refused while a single library item is scanned, which has no task, also when that starts while the backup is unpacked', async () => {
  const s = await applySetup()
  const answer = { ok: false, status: 500, message: 'Backup not applied: these tasks are still running: Scanning a library item. Wait for them to finish or cancel them, then try again.' }
  const scanning = spyOn(s.ports.scan, 'isScanningLibraryItem').mockReturnValue(true)
  await expectNotApplied(s, answer)
  scanning.mockReturnValueOnce(false)
  await expectNotApplied(s, answer)
  scanning.mockReturnValue(false)
  expect(await s.service.apply('r', 'asker')).toMatchObject({ ok: true })
})

test('apply is refused while items are quick matched, which has no task: a batch also between its items', async () => {
  const s = await applySetup()
  const answer = { ok: false, status: 500, message: 'Backup not applied: these tasks are still running: Matching library items. Wait for them to finish or cancel them, then try again.' }
  const { metadata } = s.deps.areas
  const held = Promise.withResolvers<void>()
  const batch = metadata.whileMatching(() => held.promise)
  await metadata.whileMatching(() => Promise.reject(new Error('no provider'))).catch(() => {}) // another one that failed does not end the first
  await expectNotApplied(s, answer)
  held.resolve()
  await batch
  expect(metadata.isMatching()).toBe(false)
  expect(await s.service.apply('r', 'asker')).toMatchObject({ ok: true })
})

test('apply drops the filter data before anything else can run, since an item scan would look up authors in it, and again after the clean-up', async () => {
  const s = await applySetup()
  const order: string[] = []
  const { filterData, settings } = s.deps
  const [clear, load] = [filterData.clear.bind(filterData), settings.load.bind(settings)]
  spyOn(filterData, 'clear').mockImplementation(() => (order.push('filter data'), clear()))
  spyOn(settings, 'load').mockImplementation(() => (order.push('settings'), load()))
  expect(await s.service.apply('r', 'asker')).toMatchObject({ ok: true })
  expect(order).toEqual(['filter data', 'settings', 'filter data'])
})

const LIVE_DAMAGED =
  'Nothing was changed: the live database of this server is damaged, not the backup. To recover, stop the server and rename absdatabase.sqlite in the config folder, and absdatabase.sqlite-journal, absdatabase.sqlite-wal and absdatabase.sqlite-shm if they are there. Keep the renamed files. Then put the absdatabase.sqlite from the backup (a zip file) in the config folder and start the server.'

// Only a backup that passed its own checks may be recommended in place of the live database.
test.each([
  ['a good backup: the live database is the reason, with the way to recover', LIVE_DAMAGED, () => {}],
  ['a backup from before 2.35: its version is the reason', expect.stringContaining('older than the minimum supported 2.35.0'), (file: string) => {
    const db = new Database(file)
    db.run("UPDATE migrationsMeta SET value = '2.30.0' WHERE key = 'version'")
    db.close()
  }],
  ['a damaged backup: its damage is the reason', expect.stringMatching(/^(?!.*live database)/), damageIndex]
])('damaged live database and %s; nothing changes', async (_name, message, changeBackup) => {
  const s = await applySetup()
  changeBackup(join(s.configPath, 'source.sqlite'))
  await writeBackupZip(s.zipPath, { 'absdatabase.sqlite': s.sourceDb(), details: details('r') })
  damageIndex(join(s.configPath, 'absdatabase.sqlite'))
  await expectNotApplied(s, { ok: false, status: 500, message })
  await Bun.sleep(5)
  expect(s.emits()).toEqual([])
})

test.each(['cannot be made', 'is a file'])('a restored backup folder that %s is not taken over: the one in use stays, and the next start works', async (how) => {
  let bad = ''
  const s = await applySetup({ change: (db) => (setSetting(db, 'language', 'restored'), setSetting(db, 'backupPath', (bad = join(import.meta.dir, how === 'is a file' ? 'backup-service.test.ts' : 'backup-service.test.ts/x/backups')))) })
  expect(await s.service.apply('r', 'asker')).toEqual({
    ok: false,
    status: 500,
    message: `The backup was only partly restored. The database was restored, but this failed: backup folder ("${bad}" cannot be used here, still "${s.backupDir}"). See the server logs.`
  })
  expect(s.deps.settings.serverSettings).toMatchObject({ language: 'restored', backupPath: s.backupDir })
  await s.deps.settings.load() // saved, not only in memory
  expect(s.service.backupPath()).toBe(s.backupDir)
  await s.service.start()
  expect(s.ids()).toEqual(['r'])
})

test('a restored backup folder that can be made is taken over', async () => {
  let path = ''
  const s = await applySetup({ change: (db) => setSetting(db, 'backupPath', (path = join(dirname(db.filename), 'moved/backups'))) })
  expect(await s.service.apply('r', 'asker')).toMatchObject({ ok: true })
  expect(s.service.backupPath()).toBe(path)
  expect(existsSync(path)).toBe(true)
})

test('with the real watcher and crons: both follow the restored libraries', async () => {
  const s = await applySetup({ change: (db) => (db.run("DELETE FROM libraries WHERE mediaType = 'podcast'"), db.run("UPDATE libraries SET name = 'restored', settings = json_set(settings, '$.autoScanCronExpression', '1 2 3 4 *')"), db.run('UPDATE libraryFolders SET path = ?', [join(dirname(db.filename), 'media')])) })
  const media = join(s.configPath, 'media')
  mkdirSync(media)
  s.deps.sqlite.run('UPDATE libraryFolders SET path = ?', [s.backupDir])
  const ctx = { ...s.deps, ports: () => s.ports, deps: () => s.deps } as unknown as PortContext
  const [watcher, cron] = [new WatcherService(ctx), new CronService(ctx)]
  Object.assign(s.ports, { watcher, cron })
  await cron.start()
  await watcher.start()
  try {
    const watched = () => (watcher as unknown as { libraryWatchers: { name: string; paths: string[] }[] }).libraryWatchers.map((w) => [w.name, w.paths])
    const scans = () => (cron as unknown as { libraryScanCrons: { expression: string }[] }).libraryScanCrons.map((c) => c.expression)
    expect([watched().length, scans()]).toEqual([2, []])
    expect(await s.service.apply('r', 'asker')).toMatchObject({ ok: true })
    expect(watched()).toEqual([['restored', [media]]])
    expect(scans()).toEqual(['1 2 3 4 *'])
    expect(errorLines()).toEqual([])
  } finally {
    await watcher.stop()
    await cron.stop()
  }
})

test('schedule off when backupSchedule is false', async () => {
  const { service, scheduler } = await setup()
  await service.start()
  expect(scheduler.tasks).toEqual([])
  expect(scheduleLines()).toEqual(['[BackupManager] Auto Backups are disabled'])
})

/** A started service with the schedule `expression`. */
async function scheduled(expression = '30 1 * * *', opts: Parameters<typeof setup>[0] = {}) {
  const s = await setup(opts)
  s.deps.settings.serverSettings.backupSchedule = expression
  await s.service.start()
  return s
}

test('start schedules runBackup', async () => {
  const { scheduler, ids } = await scheduled()
  expect(scheduler.active()).toEqual(['30 1 * * *'])
  expect(scheduleLines()).toEqual([])
  expect(ids()).toEqual([])
  await scheduler.due()
  expect(ids()).toEqual([ID])
})

test('without a scheduler of its own the service uses the real one', async () => {
  const s = await scheduled('* * * * * *', { realSchedule: true })
  try {
    await until(() => s.ids().length === 1)
  } finally {
    await s.service.stop()
    await s.service.runBackup() // waits for a run in progress
  }
})

test('updateCronSchedule: off → on → changed → off', async () => {
  const { service, scheduler, deps } = await setup()
  await service.start()
  const change = (value: string | false) => {
    deps.settings.serverSettings.backupSchedule = value
    service.updateCronSchedule()
    return scheduler.active()
  }
  expect(change('30 1 * * *')).toEqual(['30 1 * * *'])
  expect(change('0 2 * * *')).toEqual(['0 2 * * *'])
  expect(change(false)).toEqual([])
  expect(change(false)).toEqual([])
  expect(scheduleLines()).toEqual([
    '[BackupManager] Auto Backups are disabled',
    '[BackupManager] Starting backup schedule 30 1 * * *',
    '[BackupManager] Restarting backup schedule 0 2 * * *',
    '[BackupManager] Disabling backup schedule'
  ])
})

test('invalid expression logs and does not throw', async () => {
  const { service, scheduler, deps } = await scheduled('bad')
  expect(errorLines()).toEqual(['[BackupManager] Failed to schedule backup cron bad'])
  deps.settings.serverSettings.backupSchedule = '30 1 * * *'
  service.updateCronSchedule()
  expect(scheduler.active()).toEqual(['30 1 * * *'])
  // The old schedule does not stay when the new one is invalid.
  deps.settings.serverSettings.backupSchedule = 'bad'
  expect(() => service.updateCronSchedule()).not.toThrow()
  expect(scheduler.active()).toEqual([])
  expect(errorLines()).toHaveLength(2)
})

test('stop stops the task; nothing is scheduled or run afterwards', async () => {
  const { service, scheduler, ids } = await scheduled()
  await service.stop()
  expect(scheduler.active()).toEqual([])
  service.updateCronSchedule() // a settings request that was still open
  expect(scheduler.tasks).toHaveLength(1)
  await scheduler.tasks[0]!.fn()
  expect(ids()).toEqual([])
  await service.start()
  expect(scheduler.active()).toEqual(['30 1 * * *'])
})

test('a stop during start leaves no task, a second start no second one', async () => {
  const { service, scheduler, deps } = await setup()
  deps.settings.serverSettings.backupSchedule = '30 1 * * *'
  const starting = service.start()
  await service.stop()
  await starting
  expect(scheduler.tasks).toEqual([])
  await service.start()
  await service.start()
  expect(scheduler.active()).toEqual(['30 1 * * *'])
})

test('reload (updatePath) reschedules', async () => {
  const { service, scheduler, deps, backupDir } = await scheduled()
  deps.settings.serverSettings.backupSchedule = '0 2 * * *'
  await service.updatePath(backupDir)
  expect(scheduler.active()).toEqual(['0 2 * * *'])
  expect(scheduleLines()).toEqual(['[BackupManager] Restarting backup schedule 0 2 * * *'])
})

test('a failed scheduled backup is logged, and the next one runs', async () => {
  let broken = true
  const now = () => {
    if (broken) throw new Error('no clock')
    return NOW
  }
  const { scheduler, ids, metadataPath, notified } = await scheduled(undefined, { now })
  await scheduler.due() // rejects in no case: a rejection nobody handles ends the process
  expect(errorLines()).toEqual(['[BackupManager] Scheduled backup failed'])
  broken = false
  // A failure the backup reports itself.
  const authors = join(metadataPath, 'authors')
  renameSync(authors, `${authors}-away`)
  writeFileSync(authors, 'a file')
  await scheduler.due()
  expect(notified().map(([method]) => method)).toEqual(['onBackupFailed'])
  rmSync(authors)
  await scheduler.due()
  expect(ids()).toEqual([ID])
})

test('a scheduled backup waits for the one that runs; while it waits, no second one is queued', async () => {
  const s = await scheduled()
  const manual = s.service.runBackup()
  const first = s.scheduler.due()
  const skipped = s.scheduler.due()
  await until(() => s.snapshots().length === 1)
  expect(s.notified()).toEqual([])
  await Promise.all([manual, first, skipped])
  expect(s.notified().map(([method]) => method)).toEqual(['onBackupCompleted', 'onBackupCompleted'])

  // Only a waiting one counts: while a scheduled one runs, the next may wait.
  const running = s.scheduler.due()
  await until(() => s.snapshots().length === 1)
  await Promise.all([running, s.scheduler.due(), s.scheduler.due()])
  expect(s.notified()).toHaveLength(4)
})

test('a scheduled backup that comes due during a restore runs after it', async () => {
  const s = await applySetup({ change: (db) => (setSetting(db, 'language', 'restored'), setSetting(db, 'backupSchedule', '0 2 * * *')) })
  s.deps.settings.serverSettings.backupSchedule = '30 1 * * *'
  s.service.updateCronSchedule()
  const apply = s.service.apply('r', 'asker')
  const due = s.scheduler.due()
  await until(() => s.temps().length === 1)
  expect(s.snapshots()).toEqual([])
  expect(await apply).toMatchObject({ ok: true })
  await due
  expect(s.ids()).toEqual(['r', ID])
  expect(s.scheduler.active()).toEqual(['0 2 * * *'])
})

test('an invalid backup schedule in a restored database is logged, the restore succeeds', async () => {
  const s = await applySetup({ change: (db) => setSetting(db, 'backupSchedule', 'bad') })
  expect(await s.service.apply('r', 'asker')).toMatchObject({ ok: true })
  expect(errorLines()).toEqual(['[BackupManager] Failed to schedule backup cron bad'])
  expect(s.scheduler.active()).toEqual([])
})
