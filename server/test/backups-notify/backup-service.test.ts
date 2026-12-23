import { Database } from 'bun:sqlite'
import { expect, spyOn, test } from 'bun:test'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BackupJSON } from '../../src/backups-notify/backup'
import { BackupService } from '../../src/backups-notify/backup-service'
import { snapshotDb } from '../../src/backups-notify/db-snapshot'
import StreamZip from '../../src/lib/node-stream-zip.cjs'
import type { PortContext } from '../../src/ports/context'
import { FIXTURE_DB, logs, makeApp, useTempDir } from '../auth/helpers'
import { writeBackupZip } from '../helpers/backup-zip'
import { recordingPorts } from '../helpers/recording-ports'

useTempDir()

const NOW = new Date(2026, 0, 2, 3, 4, 5)
const ID = '2026-01-02T0304'
const FILE = `${ID}.audiobookshelf`
const details = (id: string, createdAt = 1000, key = 'sqlite') => `${id}\n${key}\n${createdAt}\n2.38.0`

async function setup(opts: { now?: () => Date; env?: Record<string, string>; dbPath?: string } = {}) {
  const { ports, calls } = recordingPorts()
  const { deps } = await makeApp({ ports, env: opts.env })
  const { configPath, metadataPath } = deps.config
  const backupDir = join(metadataPath, 'backups')
  if (!opts.env?.BACKUP_PATH) deps.settings.serverSettings.backupPath = backupDir
  const config = { ...deps.config, dbPath: opts.dbPath ?? deps.config.dbPath }
  const service = new BackupService({ ...deps, config, ports: () => ports, deps: () => deps } as unknown as PortContext, { now: opts.now ?? (() => NOW) })
  mkdirSync(join(metadataPath, 'items/li1'), { recursive: true })
  writeFileSync(join(metadataPath, 'items/li1/metadata.json'), '{"title":"T"}')
  mkdirSync(join(metadataPath, 'authors'), { recursive: true })
  writeFileSync(join(metadataPath, 'authors/a1.jpg'), 'jpg')
  return {
    deps,
    service,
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
  for (const limit of [0, 1, 20]) {
    await expect(snapshotDb(big, out, limit)).rejects.toThrow('Backup timed out')
    await Bun.sleep(400)
    expect(existsSync(out)).toBe(false)
  }
  expect(errorLines()).toEqual(Array(3).fill('[BackupManager] Backup sqlite timed out'))
})
