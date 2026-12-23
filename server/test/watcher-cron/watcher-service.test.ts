import { afterEach, beforeEach, expect, spyOn, test, type Mock } from 'bun:test'
import { EventEmitter } from 'node:events'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import * as fileIgnore from '../../src/lib/file-ignore'
import { logger } from '../../src/lib/logger'
import type Watcher from '../../src/lib/watcher'
import type { WatcherOptions } from '../../src/lib/watcher'
import type { PendingFileUpdate, TaskHandle } from '../../src/ports'
import type { PortContext } from '../../src/ports/context'
import type { LibraryWithFolders } from '../../src/services/libraries'
import { WatcherService } from '../../src/watcher-cron/watcher-service'
import { recordingPorts } from '../helpers/recording-ports'

class FakeWatcher extends EventEmitter {
  closed = false
  constructor(
    readonly paths: string[],
    readonly options: WatcherOptions
  ) {
    super()
  }
  close(): void {
    this.closed = true
  }
}

const LEVELS = ['debug', 'info', 'warn', 'error'] as const
type Level = (typeof LEVELS)[number]

let root: string
let logs: Record<Level, Mock<(...args: unknown[]) => void>>
let services: WatcherService[]

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'watcher-service-'))
  for (const dir of ['a', 'b', 'c']) mkdirSync(join(root, dir))
  logs = Object.fromEntries(LEVELS.map((level) => [level, spyOn(logger, level).mockImplementation(() => {})])) as typeof logs
  services = []
})

afterEach(async () => {
  for (const service of services) await service.stop()
  for (const level of LEVELS) logs[level].mockRestore()
  rmSync(root, { recursive: true, force: true })
})

const lines = (level: Level) => logs[level].mock.calls.map((args) => args.join(' '))

function library(id: string, name: string, dirs = ['a', 'b'], disableWatcher = false): LibraryWithFolders {
  return { id, name, settings: { disableWatcher }, folders: dirs.map((dir) => ({ id: `${id}-${dir}`, path: join(root, dir), libraryId: id })) } as unknown as LibraryWithFolders
}

function setup(libraries: LibraryWithFolders[] = [library('L1', 'Books')], { scannerDisableWatcher = false, realWatcher = false } = {}) {
  const { ports, calls } = recordingPorts()
  const watchers: FakeWatcher[] = []
  const ctx = { ports: () => ports, settings: { serverSettings: { scannerDisableWatcher } }, libraries: { getAllWithFolders: async () => libraries } } as unknown as PortContext
  const fake = (paths: string[], options: WatcherOptions) => {
    const watcher = new FakeWatcher(paths, options)
    watchers.push(watcher)
    return watcher as unknown as Watcher
  }
  const service = realWatcher ? new WatcherService(ctx) : new WatcherService(ctx, fake)
  service.pendingDelay = 50
  service.fileAddPollMs = 20
  service.ignoreRemovalDelayMs = 30
  services.push(service)
  const scans = () => calls.filter((c) => c.port === 'scan' && c.method === 'scanFilesChanged').map((c) => c.args as [PendingFileUpdate[], TaskHandle])
  const tasks = (method: string) => calls.filter((c) => c.port === 'tasks' && c.method === method).map((c) => c.args)
  const scannedPaths = () => scans().flatMap(([updates]) => updates.map((u) => u.path))
  return { service, ports, watchers, scans, tasks, scannedPaths }
}

async function started(...args: Parameters<typeof setup>) {
  const s = setup(...args)
  await s.service.start()
  return s
}

async function until(cond: () => boolean, ms = 4000): Promise<void> {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out')
    await Bun.sleep(5)
  }
}

function newFile(...parts: string[]): string {
  const path = join(root, ...parts)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, 'x')
  return path
}

// --- libraries

test("start builds one watcher per library without disableWatcher, with legacy's options", async () => {
  const { watchers } = await started([library('L1', 'Books'), library('L2', 'Off', ['c'], true), library('L3', 'Podcasts', ['c'])])
  expect(watchers.map((w) => w.paths)).toEqual([[join(root, 'a'), join(root, 'b')], [join(root, 'c')]])
  const { ignored, ...options } = watchers[0]!.options
  expect(ignored!.source).toBe('(^|[\\/\\\\])\\..')
  expect(options).toEqual({ renameDetection: true, renameTimeout: 2000, recursive: true, ignoreInitial: true, persistent: true })
  expect(lines('info')).toEqual(['[Watcher] Initializing watcher for "Books".', '[Watcher] Initializing watcher for "Podcasts".'])
  expect(lines('debug')).toContain(`[Watcher] Init watcher for library folder path "${join(root, 'a')}"`)
})

test('start with scannerDisableWatcher builds none; library changes then do nothing', async () => {
  const lib = library('L1', 'Books')
  const { service, watchers } = await started([lib], { scannerDisableWatcher: true })
  service.addLibrary(lib)
  service.updateLibrary(lib)
  service.removeLibrary(lib)
  expect(watchers).toEqual([])
  expect(lines('info')).toEqual(['[Server] Watcher is disabled'])
  expect(lines('error')).toEqual([])
})

test('addLibrary builds a watcher, warns when it is already watched, and skips disableWatcher', async () => {
  const { service, watchers } = await started([])
  service.addLibrary(library('L1', 'Books'))
  service.addLibrary(library('L1', 'Books'))
  service.addLibrary(library('L2', 'Off', ['c'], true))
  expect(watchers).toHaveLength(1)
  expect(lines('warn')).toEqual(['[Watcher] Already watching library Books'])
})

test('updateLibrary with disableWatcher closes and drops the watcher; without it builds it again', async () => {
  const { service, watchers } = await started()
  service.updateLibrary(library('L1', 'Books', ['a', 'b'], true))
  expect(watchers[0]!.closed).toBe(true)
  expect(lines('info')).toContain('[Watcher] updateLibrary: Library "Books" watcher disabled')
  service.updateLibrary(library('L1', 'Books'))
  expect(watchers).toHaveLength(2)
  expect(lines('info')).toContain('[Watcher] updateLibrary: Library "Books" watcher enabled - initializing')
})

test('updateLibrary with a changed folder list rebuilds the watcher; a name-only change keeps it and renames', async () => {
  const { service, watchers, tasks } = await started()
  service.updateLibrary(library('L1', 'Novels'))
  expect(watchers).toHaveLength(1)
  service.onFileRemoved('L1', join(root, 'a', 'gone.mp3'))
  expect(tasks('createAndAddTask')[0]![1]).toMatchObject({ subs: ['Novels'] })

  service.updateLibrary(library('L1', 'Novels', ['a', 'c']))
  expect(watchers.map((w) => w.closed)).toEqual([true, false])
  expect(watchers[1]!.paths).toEqual([join(root, 'a'), join(root, 'c')])
  expect(lines('info')).toContain('[Watcher] Re-Initializing watcher for "Novels".')
})

test('removeLibrary closes the watcher; of an unwatched library it logs an error', async () => {
  const { service, watchers } = await started()
  service.removeLibrary(library('L1', 'Books'))
  expect(watchers[0]!.closed).toBe(true)
  expect(lines('info')).toContain('[Watcher] Removed watcher for "Books"')
  service.removeLibrary(library('L1', 'Books'))
  expect(lines('error')).toEqual(['[Watcher] Library watcher not found for "Books"'])
})

test('ready, close and error of a watcher are logged', async () => {
  const { watchers } = await started()
  watchers[0]!.emit('ready')
  watchers[0]!.emit('close')
  watchers[0]!.emit('error', new Error('boom'))
  expect(lines('info')).toContain('[Watcher] "Books" Ready')
  expect(lines('debug')).toContain('[Watcher] "Books" Closed')
  expect(lines('error')).toEqual(['[Watcher] Error: boom'])
})

// --- queue and batch

test('a watcher add queues one update and one watcher-scan task, then hands both to the scanner', async () => {
  const { watchers, scans, tasks } = await started()
  const path = newFile('b', 'Author', 'Book', '01.mp3')
  watchers[0]!.emit('add', path)
  expect(tasks('createAndAddTask')).toEqual([['watcher-scan', { text: 'Scanning file changes in "Books"', key: 'MessageTaskScanningFileChanges', subs: ['Books'] }, null, true, { libraryId: 'L1', libraryName: 'Books' }]])
  expect(scans()).toEqual([])
  await until(() => scans().length > 0)
  const [updates, task] = scans()[0]!
  expect(updates).toEqual([{ path, relPath: '/Author/Book/01.mp3', folderId: 'L1-b', libraryId: 'L1', type: 'added' }])
  expect(Object.keys(updates[0]!)).toEqual(['path', 'relPath', 'folderId', 'libraryId', 'type'])
  expect(task.action).toBe('watcher-scan')
  expect(tasks('taskFinished')).toEqual([]) // the scanner finishes it
})

test("unlink queues type 'deleted', rename queues the new path as 'renamed', change queues nothing", async () => {
  const { watchers, scans } = await started()
  const at = (name: string) => join(root, 'a', name)
  watchers[0]!.emit('change', at('changed.mp3'))
  watchers[0]!.emit('unlink', at('gone.mp3'))
  watchers[0]!.emit('rename', at('old.mp3'), at('new.mp3'))
  await until(() => scans().length > 0)
  expect(scans()[0]![0].map((u) => [u.path, u.type])).toEqual([
    [at('gone.mp3'), 'deleted'],
    [at('new.mp3'), 'renamed']
  ])
})

test('the same path twice is queued once; a second event resets the timer and joins the batch and task', async () => {
  const { service, watchers, scans, tasks } = await started()
  service.pendingDelay = 200
  const first = join(root, 'a', '1.mp3')
  const second = join(root, 'a', '2.mp3')
  watchers[0]!.emit('unlink', first)
  watchers[0]!.emit('unlink', first)
  await Bun.sleep(100)
  const secondAt = performance.now()
  watchers[0]!.emit('unlink', second)
  await until(() => scans().length > 0)
  expect(performance.now() - secondAt).toBeGreaterThanOrEqual(190)
  expect(scans()[0]![0].map((u) => u.path)).toEqual([first, second])
  expect(tasks('createAndAddTask')).toHaveLength(1)

  watchers[0]!.emit('unlink', first)
  await until(() => scans().length > 1)
  expect(scans()[1]![0].map((u) => u.path)).toEqual([first])
  expect(tasks('createAndAddTask')).toHaveLength(2)
})

test('a path under no folder and an unknown library id are logged and queue nothing', async () => {
  const { service, tasks } = await started()
  service.onFileRemoved('L1', '/elsewhere/x.mp3')
  service.onFileRemoved('nope', join(root, 'a', 'x.mp3'))
  expect(lines('error')).toEqual(['[Watcher] New file folder not found in library "Books" with path "/elsewhere/x.mp3"', '[Watcher] Invalid library id from watcher nope'])
  expect(tasks('createAndAddTask')).toEqual([])
})

test('ignored files queue nothing: .part file, dotfile, file in a hidden folder', async () => {
  const { watchers, tasks } = await started()
  for (const relPath of ['/Book/01.part', '/Book/.hidden.mp3', '/.trash/01.mp3']) watchers[0]!.emit('add', join(root, 'a') + relPath)
  expect(lines('debug').filter((l) => l.startsWith('[Watcher] Ignoring'))).toEqual(['[Watcher] Ignoring .part file - "/Book/01.part"', '[Watcher] Ignoring dotfile - "/Book/.hidden.mp3"', '[Watcher] Ignoring dotpath - "/.trash/01.mp3"'])
  expect(tasks('createAndAddTask')).toEqual([])
})

test('files named after Object.prototype keys are queued like any other', async () => {
  const { watchers, scannedPaths } = await started()
  const paths = ['__proto__', 'constructor', 'toString'].map((name) => newFile('a', name, name))
  for (const path of paths) watchers[0]!.emit('add', path)
  await until(() => scannedPaths().length > 0)
  expect(scannedPaths()).toEqual(paths)
})

test('a failing scan is logged and the next batch still runs', async () => {
  const { watchers, ports } = await started()
  const error = new Error('scan failed')
  const scan = spyOn(ports.scan, 'scanFilesChanged').mockRejectedValueOnce(error)
  watchers[0]!.emit('unlink', join(root, 'a', '1.mp3'))
  await until(() => logs.error.mock.calls.length > 0)
  expect(logs.error.mock.calls).toEqual([['[Watcher] Failed to scan changed files', error]])
  watchers[0]!.emit('unlink', join(root, 'a', '2.mp3'))
  await until(() => scan.mock.calls.length > 1)
})

// --- files still being written

test('a growing file delays the batch', async () => {
  const { service, watchers, scans } = await started()
  service.fileAddPollMs = 100
  const path = newFile('a', 'big.mp3')
  watchers[0]!.emit('add', path)
  let lastAppend = 0
  for (let i = 0; i < 30; i++) {
    appendFileSync(path, 'more')
    lastAppend = performance.now()
    await Bun.sleep(10)
  }
  expect(scans()).toEqual([])
  await until(() => scans().length > 0)
  expect(performance.now() - lastAppend).toBeGreaterThanOrEqual(90)
  expect(lines('debug')).toContain(`[Watcher] Still waiting for pending files "${path}"`)
  expect(lines('debug')).toContain(`[Watcher] File finished adding at "${path}"`)
  await Bun.sleep(150)
  expect(scans()).toHaveLength(1)
})

test('200 polls drop the file and finish the task with nothing to scan', async () => {
  const { service, watchers, scans, tasks, ports } = await started()
  service.fileAddPollMs = 1
  const created = spyOn(ports.tasks, 'createAndAddTask')
  let mtime = 1
  const stat = spyOn(fileIgnore, 'getFileMTimeMs').mockImplementation(async () => mtime++)
  try {
    const path = join(root, 'a', 'endless.mp3')
    watchers[0]!.emit('add', path)
    await until(() => tasks('taskFinished').length > 0)
    expect(stat).toHaveBeenCalledTimes(200)
    expect(lines('warn')).toEqual([`[Watcher] Waiting to add file at "${path}" timeout (loop 200) - bailing`])
    expect(scans()).toEqual([])
    const task = created.mock.results[0]!.value as TaskHandle
    expect(tasks('taskFinished')).toEqual([[task]])
    expect(task.toJSON()).toMatchObject({ isFinished: true, description: 'No files to scan', descriptionKey: 'MessageTaskNoFilesToScan' })
  } finally {
    stat.mockRestore()
  }
})

// --- ignored paths

test('an ignored dir queues nothing, until ignoreRemovalDelayMs after removeIgnoreDir', async () => {
  const { service, watchers, tasks } = await started()
  const dir = join(root, 'a', 'pod')
  const emitAll = () => {
    watchers[0]!.emit('add', join(dir, '1.mp3'))
    watchers[0]!.emit('unlink', join(dir, '2.mp3'))
    watchers[0]!.emit('rename', join(root, 'a', 'x.mp3'), join(dir, '3.mp3'))
  }
  service.addIgnoreDir(`${dir}/`)
  service.addIgnoreDir(dir)
  expect(lines('debug').filter((l) => l.includes('addIgnoreDir'))).toEqual([`[Watcher] addIgnoreDir: Ignoring directory "${dir}"`])
  emitAll()
  service.removeIgnoreDir(dir)
  emitAll()
  expect(tasks('createAndAddTask')).toEqual([])
  await until(() => lines('debug').includes(`[Watcher] removeIgnoreDir: No longer ignoring directory "${dir}"`))
  emitAll()
  expect(tasks('createAndAddTask')).toHaveLength(1)
})

test('addIgnoreDir during the grace cancels the removal; removeIgnoreDir of a path not ignored is logged', async () => {
  const { service, watchers, tasks } = await started()
  const dir = join(root, 'a', 'pod')
  service.addIgnoreDir(dir)
  service.removeIgnoreDir(dir)
  service.addIgnoreDir(dir)
  await Bun.sleep(80)
  watchers[0]!.emit('unlink', join(dir, '1.mp3'))
  expect(tasks('createAndAddTask')).toEqual([])
  service.removeIgnoreDir('/not/ignored/')
  expect(lines('debug')).toContain('[Watcher] removeIgnoreDir: Path is not being ignored "/not/ignored"')
})

// Legacy bug, kept (`porting/watcher-cron.md`): one timer for all dirs.
test('removing a second ignored dir during the grace leaves the first one ignored', async () => {
  const { service, watchers, tasks } = await started()
  const [first, second] = [join(root, 'a', 'one'), join(root, 'a', 'two')]
  for (const dir of [first, second]) service.addIgnoreDir(dir)
  for (const dir of [first, second]) service.removeIgnoreDir(dir)
  await until(() => lines('debug').includes(`[Watcher] removeIgnoreDir: No longer ignoring directory "${second}"`))
  watchers[0]!.emit('unlink', join(first, '1.mp3'))
  expect(tasks('createAndAddTask')).toEqual([])
  watchers[0]!.emit('unlink', join(second, '1.mp3'))
  expect(tasks('createAndAddTask')).toHaveLength(1)
})

test('checkShouldIgnoreFilePath answers true for a downloading path and a pending one', async () => {
  const { service } = await started()
  const path = join(root, 'a', 'episode.mp3')
  expect(service.checkShouldIgnoreFilePath(path)).toBe(false)
  service.ignoreDownloadingPath(path)
  expect(service.checkShouldIgnoreFilePath(path)).toBe(true)
  service.unignoreDownloadingPath(path)
  expect(service.checkShouldIgnoreFilePath(path)).toBe(false)
  service.onFileRemoved('L1', path)
  expect(service.checkShouldIgnoreFilePath(path)).toBe(true)
})

test('onFileAdded without a watcher event (POST /api/watcher/update) queues like an add', async () => {
  const { service, scans } = await started()
  const path = newFile('a', '01.mp3')
  service.onFileAdded('L1', path)
  await until(() => scans().length > 0)
  expect(scans()[0]![0]).toEqual([{ path, relPath: '/01.mp3', folderId: 'L1-a', libraryId: 'L1', type: 'added' }])
})

// --- real watcher and stop

test('with the real watcher a new file reaches the scanner and a dotfile beside it does not', async () => {
  const { scannedPaths } = await started([library('L1', 'Books')], { realWatcher: true })
  await until(() => lines('info').includes('[Watcher] "Books" Ready'))
  newFile('a', '.hidden.mp3')
  const path = newFile('a', '01.mp3')
  await until(() => scannedPaths().length > 0, 10_000)
  await until(() => lines('debug').includes('[Watcher] Ignoring dotfile - "/.hidden.mp3"'), 10_000)
  expect(scannedPaths()).toEqual([path])
}, 25_000)

test('stop closes every watcher, logs it, and nothing is scanned or watched afterwards', async () => {
  const { service, watchers, scans } = await started([library('L1', 'Books'), library('L2', 'Podcasts', ['c'])])
  service.onFileRemoved('L1', join(root, 'a', '1.mp3'))
  await service.stop()
  expect(watchers.map((w) => w.closed)).toEqual([true, true])
  expect(lines('info')).toContain('[Server] Watcher Closed')
  // The HTTP server is still up while the background services stop.
  service.onFileRemoved('L1', join(root, 'a', '2.mp3'))
  service.addLibrary(library('L3', 'Late', ['c']))
  await Bun.sleep(120)
  expect(scans()).toEqual([])
  expect(watchers).toHaveLength(2)
})

test('stop leaves no timer or handle: the process exits on its own', async () => {
  const from = (path: string) => JSON.stringify(resolve(import.meta.dir, path))
  const dir = JSON.stringify(join(root, 'a'))
  // Legacy's own delays (10 s batch, 3 s poll, 5 s ignore removal): any timer left keeps the child alive past the kill.
  const script = `
    import { writeFileSync } from 'node:fs'
    import { WatcherService } from ${from('../../src/watcher-cron/watcher-service')}
    import { recordingPorts } from ${from('../helpers/recording-ports')}
    const { ports, calls } = recordingPorts()
    const library = { id: 'L1', name: 'Books', settings: {}, folders: [{ id: 'F1', path: ${dir}, libraryId: 'L1' }] }
    const service = new WatcherService({ ports: () => ports, settings: { serverSettings: {} }, libraries: { getAllWithFolders: async () => [library] } })
    await service.start()
    const add = (name) => {
      writeFileSync(${dir} + '/' + name, 'x')
      service.onFileAdded('L1', ${dir} + '/' + name)
    }
    add('polling.mp3')
    await Bun.sleep(300)
    service.addIgnoreDir('/one')
    service.addIgnoreDir('/two')
    service.removeIgnoreDir('/one')
    add('stat-in-flight.mp3')
    await service.stop()
    service.removeIgnoreDir('/two') // the downloads service stops after the watcher
    console.log(calls.map((c) => c.method).join())
  `
  const child = Bun.spawn([process.execPath, '-e', script], { stdout: 'pipe', stderr: 'inherit' })
  const timer = setTimeout(() => child.kill(), 3000)
  const code = await child.exited
  clearTimeout(timer)
  expect(code).toBe(0)
  expect((await new Response(child.stdout).text()).trim().split('\n').at(-1)).toBe('createAndAddTask')
})
