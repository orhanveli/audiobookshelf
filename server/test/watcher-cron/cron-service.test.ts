import { afterEach, beforeEach, expect, spyOn, test, type Mock } from 'bun:test'
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import * as startupCleanup from '../../src/db/startup-cleanup'
import type { AppDeps } from '../../src/deps'
import { cronValidate, validatePattern } from '../../src/lib/cron-validate'
import { logger } from '../../src/lib/logger'
import type { LibraryItemExpanded } from '../../src/ports'
import type { PortContext } from '../../src/ports/context'
import { CronService } from '../../src/watcher-cron/cron-service'
import { FIXTURE_DB, makeApp, useTempDir } from '../auth/helpers'
import { recordingPorts } from '../helpers/recording-ports'

useTempDir()

const DATE = '2026-12-16 10:00:00.000 +00:00'
const PAST = '2020-01-01 10:00:00.000 +00:00'
const NIGHTLY = '30 0 * * *'
const HOURLY = '0 * * * *'

const LEVELS = ['debug', 'info', 'warn', 'error'] as const
type Level = (typeof LEVELS)[number]
/** Set by `setup()`. */
let logged = {} as Record<Level, Mock<(...args: unknown[]) => void>>
/** Log lines, scheduler calls and stub calls, in the order they happened. */
let events: string[]
let services: CronService[]

beforeEach(() => {
  events = []
  services = []
})
afterEach(async () => {
  for (const service of services) {
    service.stopTimeoutMs = 10
    await service.stop()
  }
  for (const spy of Object.values(logged)) spy.mockRestore()
  logged = {} as typeof logged
})

const lines = (level: Level) => logged[level].mock.calls.map((args) => String(args[0]))

interface FakeTask {
  expression: string
  fn: () => unknown
  stopped: boolean
}

/** `CronService` on a copy of the fixture DB, with a fake scheduler, recording ports and stubbed session sweeps. */
async function setup() {
  const { ports, calls } = recordingPorts()
  const { deps } = await makeApp({ ports })
  calls.length = 0
  const { sqlite } = deps
  const id = (query: string) => (sqlite.query(query).get() as { id: string }).id
  const ids = {
    books: id("SELECT id FROM libraries WHERE name = 'Books'"),
    podcasts: id("SELECT id FROM libraries WHERE name = 'Podcasts'"),
    podcast: id('SELECT id FROM podcasts'),
    item: id("SELECT id FROM libraryItems WHERE mediaType = 'podcast'"),
    user: id('SELECT id FROM users ORDER BY rowid LIMIT 1')
  }
  logged = Object.fromEntries(LEVELS.map((level) => [level, spyOn(logger, level).mockImplementation((...args: unknown[]) => void events.push(String(args[0])))])) as typeof logged

  const shares = { closeStaleOpenShareSessions: () => void events.push('shares sweep') }
  const playbackSessions = {
    closeStaleOpenSessions: async () => {
      await Bun.sleep(5)
      events.push('playback sweep')
    }
  }
  const ctx = { ...deps, ports: () => ports, deps: () => ({ shares, areas: { playback: { playbackSessions } } }) as unknown as AppDeps } satisfies PortContext

  const tasks: FakeTask[] = []
  const service = new CronService(ctx, {
    schedule: (expression, fn) => {
      validatePattern(expression)
      events.push(`schedule ${expression}`)
      const task = { expression, fn, stopped: false }
      tasks.push(task)
      return { start: () => {}, stop: () => void (task.stopped = true) }
    },
    validate: cronValidate
  })
  services.push(service)

  return {
    service,
    ports,
    ctx,
    sqlite,
    ids,
    shares,
    playbackSessions,
    tasks,
    running: () => tasks.filter((t) => !t.stopped).map((t) => t.expression),
    task: (expression: string) => tasks.findLast((t) => t.expression === expression)!,
    callsOf: (method: string) => calls.filter((c) => c.method === method).map((c) => c.args),
    checkedIds: () => calls.filter((c) => c.method === 'runEpisodeCheck').map((c) => (c.args[0] as LibraryItemExpanded).id),
    setLibraryCron: (libraryId: string, expression: string | null) => sqlite.run("UPDATE libraries SET settings = json_set(settings, '$.autoScanCronExpression', ?) WHERE id = ?", [expression, libraryId]),
    setPodcastCron: (expression: string | null, enabled = 1) => sqlite.run('UPDATE podcasts SET autoDownloadEpisodes = ?, autoDownloadSchedule = ? WHERE id = ?', [enabled, expression, ids.podcast]),
    addPodcast: (name: string, expression: string, libraryId = ids.podcasts) => {
      sqlite.run('INSERT INTO podcasts (id, title, autoDownloadEpisodes, autoDownloadSchedule, createdAt, updatedAt) VALUES (?, ?, 1, ?, ?, ?)', [`pod-${name}`, name, expression, DATE, DATE])
      sqlite.run("INSERT INTO libraryItems (id, mediaId, mediaType, libraryId, createdAt, updatedAt) VALUES (?, ?, 'podcast', ?, ?, ?)", [`li-${name}`, `pod-${name}`, libraryId, DATE, DATE])
      return `li-${name}`
    },
    library: async (libraryId: string) => (await deps.libraries.findByIdWithFolders(libraryId))!,
    podcastItem: async () => (await deps.libraryItems.getExpandedById(ids.item))!
  }
}
type Setup = Awaited<ReturnType<typeof setup>>

/** Replaces `runEpisodeCheck` with one whose answers the test gives. */
function heldChecks({ ports }: Setup) {
  const checks: Array<{ id: string; resolve: (keep: boolean) => void }> = []
  spyOn(ports.podcastDownloads, 'runEpisodeCheck').mockImplementation((item) => new Promise((resolve) => checks.push({ id: item.id, resolve })))
  return checks
}

async function until(cond: () => boolean): Promise<void> {
  const end = Date.now() + 2000
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out')
    await Bun.sleep(1)
  }
}

// --- start

test('start runs the start-up cleanup once before scheduling anything, and again after a stop', async () => {
  const s = await setup()
  const plant = () => {
    s.sqlite.run("INSERT INTO mediaProgresses (id, mediaItemId, mediaItemType, userId, createdAt, updatedAt) VALUES ('mp-1', 'item-dup', 'book', ?, ?, ?), ('mp-2', 'item-dup', 'book', ?, ?, ?)", [s.ids.user, DATE, PAST, s.ids.user, DATE, DATE])
    s.sqlite.run("INSERT INTO sessions (id, refreshToken, expiresAt, userId, createdAt, updatedAt) VALUES ('s-expired', 'rt', ?, ?, ?, ?)", [PAST, s.ids.user, DATE, DATE])
    s.sqlite.run("INSERT INTO apiKeys (id, name, isActive, expiresAt, userId, createdAt, updatedAt) VALUES ('k-expired', 'k', 1, ?, ?, ?, ?)", [PAST, s.ids.user, DATE, DATE])
  }
  const cleaned = ['Found duplicate mediaProgress for mediaItem "item-dup" - removing it', '[Database] Cleaned up 1 expired sessions', '[Database] Deactivated 1 expired api keys', `schedule ${NIGHTLY}`]
  plant()
  await s.service.start()
  expect(events).toEqual(cleaned)
  expect(s.sqlite.query("SELECT id FROM mediaProgresses WHERE mediaItemId = 'item-dup'").all()).toEqual([{ id: 'mp-2' }])
  expect(s.sqlite.query("SELECT id FROM sessions WHERE id = 's-expired'").all()).toEqual([])
  expect(s.sqlite.query("SELECT isActive FROM apiKeys WHERE id = 'k-expired'").all()).toEqual([{ isActive: 0 }])

  await s.service.stop()
  s.sqlite.run("DELETE FROM mediaProgresses WHERE id = 'mp-2'")
  s.sqlite.run("DELETE FROM apiKeys WHERE id = 'k-expired'")
  plant()
  events = []
  await s.service.start()
  expect(events).toEqual(cleaned)
  expect(s.running()).toEqual([NIGHTLY])
})

test('start schedules the nightly cron first, then one cron per library with an expression, then the podcast crons', async () => {
  const s = await setup()
  s.setLibraryCron(s.ids.podcasts, '0 2 * * *')
  s.setPodcastCron(HOURLY)
  await s.service.start()
  expect(s.running()).toEqual([NIGHTLY, '0 2 * * *', HOURLY])
  expect(lines('debug')).toEqual(['[CronManager] Init library scan cron for Podcasts on schedule 0 2 * * *', '[CronManager] Found 1 podcast episode schedules to start', `[CronManager] Scheduling podcast episode check cron "${HOURLY}" for 1 item(s)`])
})

test('start groups podcasts by schedule, in first-seen order', async () => {
  const s = await setup()
  s.setPodcastCron('5 * * * *')
  s.addPodcast('a', '1 * * * *')
  const second = s.addPodcast('b', '5 * * * *')
  await s.service.start()
  expect(s.running()).toEqual([NIGHTLY, '5 * * * *', '1 * * * *'])
  await s.task('5 * * * *').fn()
  expect(s.checkedIds()).toEqual([s.ids.item, second])
  expect(lines('debug')).toContain('[CronManager] Start executing podcast cron 5 * * * * for 2 item(s)')
})

test('a podcast row with no library item is removed by the start-up cleanup before the crons start; without the cleanup it is skipped', async () => {
  const s = await setup()
  const plant = () => s.sqlite.run("INSERT INTO podcasts (id, title, autoDownloadEpisodes, autoDownloadSchedule, createdAt, updatedAt) VALUES ('pod-orphan', 'Orphan', 1, ?, ?, ?)", [HOURLY, DATE, DATE])
  plant()
  await s.service.start()
  expect(events).toEqual(['Found podcast "Orphan" with no libraryItem - removing it', `schedule ${NIGHTLY}`])
  expect(s.sqlite.query("SELECT id FROM podcasts WHERE id = 'pod-orphan'").all()).toEqual([])
  await s.service.stop()

  plant()
  events = []
  const cleanup = spyOn(startupCleanup, 'runStartupCleanup').mockResolvedValue()
  try {
    await s.service.start()
  } finally {
    cleanup.mockRestore()
  }
  expect(events).toEqual([`schedule ${NIGHTLY}`])
})

test('an invalid podcast schedule is logged and schedules nothing; the other schedules start', async () => {
  const s = await setup()
  s.setPodcastCron('not a cron')
  s.addPodcast('proto', '__proto__')
  s.addPodcast('ok', HOURLY)
  await s.service.start()
  const invalid = (expression: string) => `[CronManager] Invalid auto download schedule cron expression "${expression}" - not starting podcast episode check cron`
  expect(lines('error')).toEqual([invalid('not a cron'), invalid('__proto__')])
  expect(s.running()).toEqual([NIGHTLY, HOURLY])
})

test('an invalid library expression is logged and skips only that library, in start and in reload', async () => {
  const s = await setup()
  s.setLibraryCron(s.ids.books, '61 * * * *')
  s.setLibraryCron(s.ids.podcasts, '0 2 * * *')
  s.setPodcastCron(HOURLY)
  const line = `[CronManager] Invalid auto scan cron expression "61 * * * *" for library ${s.ids.books} - not starting library scan cron`
  await s.service.start()
  expect(lines('error')).toEqual([line])
  expect(s.running()).toEqual([NIGHTLY, '0 2 * * *', HOURLY])
  await s.service.reload()
  expect(lines('error')).toEqual([line, line])
  expect(s.running()).toEqual([NIGHTLY, '0 2 * * *', HOURLY])
})

test("updateLibraryScanCron with an invalid expression throws validatePattern's message; the old cron is gone", async () => {
  const s = await setup()
  s.setLibraryCron(s.ids.books, '0 2 * * *')
  await s.service.start()
  s.setLibraryCron(s.ids.books, '61 * * * *')
  const library = await s.library(s.ids.books)
  expect(() => s.service.updateLibraryScanCron(library)).toThrow('61 is a invalid expression for minute')
  expect(s.running()).toEqual([NIGHTLY])
})

// --- nightly cleanup

test('runOpenSessionCleanup sweeps shares, then playback sessions, then expired sessions and API keys', async () => {
  const s = await setup()
  s.sqlite.run("INSERT INTO sessions (id, refreshToken, expiresAt, userId, createdAt, updatedAt) VALUES ('s-expired', 'rt', ?, ?, ?, ?)", [PAST, s.ids.user, DATE, DATE])
  s.sqlite.run("INSERT INTO apiKeys (id, name, isActive, expiresAt, userId, createdAt, updatedAt) VALUES ('k-expired', 'k', 1, ?, ?, ?, ?)", [PAST, s.ids.user, DATE, DATE])
  await s.service.runOpenSessionCleanup()
  expect(events).toEqual(['[CronManager] Open session cleanup cron executing', 'shares sweep', 'playback sweep', '[Database] Cleaned up 1 expired sessions', '[Database] Deactivated 1 expired api keys'])
  expect(s.sqlite.query("SELECT id FROM sessions WHERE id = 's-expired'").all()).toEqual([])
  expect(s.sqlite.query("SELECT isActive FROM apiKeys WHERE id = 'k-expired'").all()).toEqual([{ isActive: 0 }])
})

test('a failing step of the nightly cleanup is logged and the other steps still run', async () => {
  const s = await setup()
  await s.service.start()
  const error = new Error('sweep failed')
  spyOn(s.shares, 'closeStaleOpenShareSessions').mockImplementation(() => {
    throw error
  })
  spyOn(s.playbackSessions, 'closeStaleOpenSessions').mockRejectedValue(error)
  s.sqlite.run("INSERT INTO sessions (id, refreshToken, expiresAt, userId, createdAt, updatedAt) VALUES ('s-expired', 'rt', ?, ?, ?, ?)", [PAST, s.ids.user, DATE, DATE])
  await s.task(NIGHTLY).fn()
  expect(logged.error.mock.calls).toEqual([
    ['[CronManager] Open session cleanup step failed', error],
    ['[CronManager] Open session cleanup step failed', error]
  ])
  expect(lines('info')).toEqual(['[Database] Cleaned up 1 expired sessions'])
})

// --- library scans

test('a library cron firing re-reads the library and scans it without awaiting the scan', async () => {
  const s = await setup()
  s.setLibraryCron(s.ids.books, '0 2 * * *')
  await s.service.start()
  s.sqlite.run("UPDATE libraries SET name = 'Renamed' WHERE id = ?", [s.ids.books])
  const scan = spyOn(s.ports.scan, 'scan').mockImplementation(() => new Promise(() => {}))
  await s.task('0 2 * * *').fn()
  expect(scan.mock.calls).toEqual([[await s.library(s.ids.books), false]])
  expect(lines('debug')).toContain('[CronManager] Library scan cron executing for Renamed')
})

test('a library deleted since its cron was scheduled is logged and nothing is scanned', async () => {
  const s = await setup()
  s.setLibraryCron(s.ids.books, '0 2 * * *')
  await s.service.start()
  s.sqlite.run('DELETE FROM libraries WHERE id = ?', [s.ids.books])
  await s.task('0 2 * * *').fn()
  expect(lines('error')).toEqual([`[CronManager] Library not found for scan cron ${s.ids.books}`])
  expect(s.callsOf('scan')).toEqual([])
})

test('a failing library scan is logged, whether it rejects, throws or cannot read the library', async () => {
  const s = await setup()
  s.setLibraryCron(s.ids.books, '0 2 * * *')
  await s.service.start()
  const error = new Error('scan failed')
  const scan = spyOn(s.ports.scan, 'scan').mockRejectedValueOnce(error)
  await s.task('0 2 * * *').fn()
  await until(() => logged.error.mock.calls.length === 1)
  scan.mockImplementationOnce(() => {
    throw error
  })
  await s.task('0 2 * * *').fn()
  spyOn(s.ctx.libraries, 'findByIdWithFolders').mockRejectedValueOnce(error)
  await s.task('0 2 * * *').fn()
  expect(logged.error.mock.calls).toEqual(Array.from({ length: 3 }, () => ['[CronManager] Library scan cron failed', error]))
})

test('updateLibraryScanCron starts, replaces, keeps and removes the cron of a library', async () => {
  const s = await setup()
  await s.service.start()
  const update = async (expression: string | null) => {
    s.setLibraryCron(s.ids.books, expression)
    s.service.updateLibraryScanCron(await s.library(s.ids.books))
    return s.running()
  }
  expect(await update(null)).toEqual([NIGHTLY])
  expect(await update('0 2 * * *')).toEqual([NIGHTLY, '0 2 * * *'])
  expect(await update('0 2 * * *')).toEqual([NIGHTLY, '0 2 * * *'])
  expect(s.tasks).toHaveLength(2)
  expect(await update('0 3 * * *')).toEqual([NIGHTLY, '0 3 * * *'])
  expect(await update(null)).toEqual([NIGHTLY])
  expect(lines('debug').filter((l) => l.includes('Removing'))).toEqual(Array.from({ length: 2 }, () => '[CronManager] Removing library scan cron for Books'))
})

// Legacy bug, kept (`porting/watcher-cron.md`).
test('removeCronForLibrary drops the entry without stopping its task; stop still stops it', async () => {
  const s = await setup()
  s.setLibraryCron(s.ids.books, '0 2 * * *')
  await s.service.start()
  const library = await s.library(s.ids.books)
  s.service.removeCronForLibrary(library)
  expect(s.running()).toEqual([NIGHTLY, '0 2 * * *'])
  s.service.updateLibraryScanCron(library) // no entry left, so it starts a second one
  expect(s.running()).toEqual([NIGHTLY, '0 2 * * *', '0 2 * * *'])
  await s.service.stop()
  expect(s.running()).toEqual([])
})

// --- podcast episode checks

test('a podcast cron checks each item; false drops the item, and the last one dropped stops and removes the cron', async () => {
  const s = await setup()
  s.setPodcastCron(HOURLY)
  const second = s.addPodcast('second', HOURLY)
  await s.service.start()
  const keep = new Set([second])
  const check = spyOn(s.ports.podcastDownloads, 'runEpisodeCheck').mockImplementation(async (item) => keep.has(item.id))
  await s.task(HOURLY).fn()
  expect(check.mock.calls.map(([item]) => item.id)).toEqual([s.ids.item, second])
  expect(lines('debug')).toContain(`[CronManager] Finished executing podcast cron ${HOURLY} for 2 item(s)`)
  expect(s.running()).toEqual([NIGHTLY, HOURLY])

  keep.clear()
  await s.task(HOURLY).fn()
  expect(check.mock.calls.slice(2).map(([item]) => item.id)).toEqual([second])
  expect(lines('info')).toEqual([`[CronManager] Stopping & removing podcast episode cron for ${HOURLY}`])
  expect(s.running()).toEqual([NIGHTLY])
})

test('a missing item is logged and dropped from its cron', async () => {
  const s = await setup()
  s.setPodcastCron(HOURLY)
  const gone = s.addPodcast('gone', HOURLY)
  await s.service.start()
  s.sqlite.run('DELETE FROM libraryItems WHERE id = ?', [gone])
  const check = spyOn(s.ports.podcastDownloads, 'runEpisodeCheck').mockResolvedValue(true)
  await s.task(HOURLY).fn()
  await s.task(HOURLY).fn()
  expect(lines('error').filter((l) => l.startsWith('[CronManager]'))).toEqual([`[CronManager] Library item ${gone} not found for episode check cron ${HOURLY}`])
  expect(check.mock.calls.map(([item]) => item.id)).toEqual([s.ids.item, s.ids.item])
})

test('a failing item is logged and kept in its cron, and the next item is still checked', async () => {
  const s = await setup()
  s.setPodcastCron(HOURLY)
  const [second, third] = [s.addPodcast('second', HOURLY), s.addPodcast('third', HOURLY)]
  await s.service.start()
  const error = new Error('feed broke')
  const check = spyOn(s.ports.podcastDownloads, 'runEpisodeCheck').mockResolvedValue(true)
  const load = s.ctx.libraryItems.getExpandedById.bind(s.ctx.libraryItems)
  const loading = spyOn(s.ctx.libraryItems, 'getExpandedById').mockImplementation((id) => (id === second ? Promise.reject(error) : load(id)))
  check.mockRejectedValueOnce(error)
  await s.task(HOURLY).fn()
  expect(logged.error.mock.calls).toEqual(Array.from({ length: 2 }, () => ['[CronManager] Podcast episode check failed', error]))
  expect(check.mock.calls.map(([item]) => item.id)).toEqual([s.ids.item, third])

  loading.mockImplementation(load)
  await s.task(HOURLY).fn()
  expect(check.mock.calls.slice(2).map(([item]) => item.id)).toEqual([s.ids.item, second, third])
})

test('a podcast cron firing while the same expression still runs warns and does not run', async () => {
  const s = await setup()
  s.setPodcastCron(HOURLY)
  await s.service.start()
  const checks = heldChecks(s)
  const first = s.task(HOURLY).fn()
  await until(() => checks.length === 1)
  await s.task(HOURLY).fn()
  expect(lines('warn')).toEqual([`[CronManager] Podcast cron "${HOURLY}" is already executing`])
  checks[0]!.resolve(true)
  await first
  void s.task(HOURLY).fn()
  await until(() => checks.length === 2)
  checks[1]!.resolve(true)
})

// Upstream #5090: legacy leaves the expression of the emptied cron marked as executing.
test('after a cron is removed because it emptied, a new cron with the same expression runs', async () => {
  const s = await setup()
  s.setPodcastCron(HOURLY)
  await s.service.start()
  await s.task(HOURLY).fn() // the recording port answers false
  s.service.checkUpdatePodcastCron(await s.podcastItem())
  expect(s.running()).toEqual([NIGHTLY, HOURLY])
  await s.task(HOURLY).fn()
  expect(s.checkedIds()).toEqual([s.ids.item, s.ids.item])
  expect(lines('warn')).toEqual([])
})

test('checkUpdatePodcastCron moves the item to the cron of its schedule, starts a new one, or only removes it', async () => {
  const s = await setup()
  s.setPodcastCron(HOURLY)
  const other = s.addPodcast('other', '5 * * * *')
  await s.service.start()
  const update = async (expression: string, enabled = 1) => {
    s.setPodcastCron(expression, enabled)
    s.service.checkUpdatePodcastCron(await s.podcastItem())
    return s.running()
  }
  expect(await update('5 * * * *')).toEqual([NIGHTLY, '5 * * * *'])
  expect(lines('info')).toEqual([`[CronManager] Stopping & removing podcast episode cron for ${HOURLY}`, '[CronManager] Added podcast "Fixture Podcast" to auto dl episode cron "5 * * * *"'])
  expect(await update('9 * * * *')).toEqual([NIGHTLY, '5 * * * *', '9 * * * *'])
  expect(await update('9 * * * *', 0)).toEqual([NIGHTLY, '5 * * * *'])
  await s.task('5 * * * *').fn()
  expect(s.checkedIds()).toEqual([other])
})

test('updateBackupCronSchedule calls backups.updateCronSchedule', async () => {
  const s = await setup()
  s.service.updateBackupCronSchedule()
  expect(s.callsOf('updateCronSchedule')).toEqual([[]])
})

// --- reload

test('reload drops crons of libraries and podcasts that no longer exist and schedules the ones that do', async () => {
  const s = await setup()
  s.setLibraryCron(s.ids.books, '0 2 * * *')
  s.setLibraryCron(s.ids.podcasts, '0 3 * * *')
  s.setPodcastCron(HOURLY)
  await s.service.start()
  await s.task(HOURLY).fn() // empties the cron, so its expression stays marked as executing
  s.service.checkUpdatePodcastCron(await s.podcastItem())
  const before = [...s.tasks]

  s.sqlite.run('DELETE FROM libraries WHERE id = ?', [s.ids.podcasts])
  s.sqlite.run('DELETE FROM libraryItems WHERE id = ?', [s.ids.item])
  s.sqlite.run('DELETE FROM podcasts WHERE id = ?', [s.ids.podcast])
  s.sqlite.run("INSERT INTO libraries (id, name, displayOrder, mediaType, settings, createdAt, updatedAt) VALUES ('L3', 'Third', 9, 'podcast', json_object('autoScanCronExpression', '0 4 * * *'), ?, ?)", [DATE, DATE])
  s.sqlite.run("INSERT INTO sessions (id, refreshToken, expiresAt, userId, createdAt, updatedAt) VALUES ('s-expired', 'rt', ?, ?, ?, ?)", [PAST, s.ids.user, DATE, DATE])
  events = []
  await s.service.reload()
  expect(before.map((t) => [t.expression, t.stopped])).toEqual([[NIGHTLY, false], ['0 2 * * *', true], ['0 3 * * *', true], [HOURLY, true], [HOURLY, true]])
  expect(s.running()).toEqual([NIGHTLY, '0 2 * * *', '0 4 * * *'])
  expect(events.filter((e) => e.startsWith('[Database]'))).toEqual([]) // no start-up cleanup

  // The expression is free again.
  const item = s.addPodcast('restored', HOURLY, 'L3')
  await s.service.reload()
  expect(s.running()).toEqual([NIGHTLY, '0 2 * * *', '0 4 * * *', HOURLY])
  await s.task(HOURLY).fn()
  expect(s.checkedIds()).toEqual([s.ids.item, item])
})

test('overlapping reloads, and a cron update between them, leave one task per library', async () => {
  const s = await setup()
  s.setLibraryCron(s.ids.books, '0 2 * * *')
  await s.service.start()
  const library = await s.library(s.ids.books)
  const reloads = [s.service.reload(), s.service.reload()]
  s.service.updateLibraryScanCron(library)
  await Promise.all(reloads)
  expect(s.running()).toEqual([NIGHTLY, '0 2 * * *'])
})

test('a check running through a reload ends without touching the new cron of the same expression', async () => {
  const s = await setup()
  s.setPodcastCron(HOURLY)
  s.addPodcast('second', HOURLY)
  await s.service.start()
  const checks = heldChecks(s)
  const old = s.task(HOURLY).fn()
  await until(() => checks.length === 1)
  await s.service.reload()
  void s.task(HOURLY).fn()
  await until(() => checks.length === 2)
  checks[0]!.resolve(false)
  await old
  expect(checks).toHaveLength(2) // the old run did not go on to its second item
  await s.task(HOURLY).fn()
  expect(lines('warn')).toEqual([`[CronManager] Podcast cron "${HOURLY}" is already executing`]) // the new run's mark is still there
  expect(s.running()).toEqual([NIGHTLY, HOURLY])
  checks[1]!.resolve(true)
  await until(() => checks.length === 3)
  checks[2]!.resolve(true)
})

test('a last check that answers false after a reload does not remove the new cron', async () => {
  const s = await setup()
  s.setPodcastCron(HOURLY)
  await s.service.start()
  const checks = heldChecks(s)
  const old = s.task(HOURLY).fn()
  await until(() => checks.length === 1)
  await s.service.reload()
  checks[0]!.resolve(false)
  await old
  expect(s.running()).toEqual([NIGHTLY, HOURLY])
  expect(lines('info')).toEqual([])
})

test('a cron update between the reads and the swap of a reload wins over the values read before it', async () => {
  const s = await setup()
  s.setLibraryCron(s.ids.books, '0 2 * * *')
  s.setPodcastCron(HOURLY)
  await s.service.start()

  const readLibraries = s.ctx.libraries.getAllWithFolders.bind(s.ctx.libraries)
  spyOn(s.ctx.libraries, 'getAllWithFolders').mockImplementationOnce(async () => {
    const stale = await readLibraries()
    s.setLibraryCron(s.ids.books, '0 3 * * *')
    s.service.updateLibraryScanCron(await s.library(s.ids.books))
    return stale
  })
  await s.service.reload()
  expect(s.running()).toEqual([NIGHTLY, '0 3 * * *', HOURLY])

  const internals = s.service as unknown as { podcastItemIdsByExpression(): Promise<Map<string, string[]>> }
  const readPodcasts = internals.podcastItemIdsByExpression.bind(s.service)
  spyOn(internals, 'podcastItemIdsByExpression').mockImplementationOnce(async () => {
    const stale = await readPodcasts()
    s.setPodcastCron('5 * * * *')
    s.service.checkUpdatePodcastCron(await s.podcastItem())
    return stale
  })
  await s.service.reload()
  expect(s.running()).toEqual([NIGHTLY, '0 3 * * *', '5 * * * *'])
})

/** Two podcasts on one schedule, the first check held, then auto-download turned off for both: the cron is gone, its run is not. */
async function emptiedDuringCheck() {
  const s = await setup()
  s.setPodcastCron(HOURLY)
  const second = s.addPodcast('second', HOURLY)
  await s.service.start()
  const checks = heldChecks(s)
  const run = s.task(HOURLY).fn()
  await until(() => checks.length === 1)
  s.sqlite.run('UPDATE podcasts SET autoDownloadEpisodes = 0')
  for (const id of [s.ids.item, second]) s.service.checkUpdatePodcastCron((await s.ctx.libraryItems.getExpandedById(id))!)
  expect(s.running()).toEqual([NIGHTLY])
  return { s, checks, run }
}

test('a run whose cron was emptied during the check ends on a reload and leaves the new cron listed', async () => {
  const { s, checks, run } = await emptiedDuringCheck()
  s.sqlite.run('UPDATE podcasts SET autoDownloadEpisodes = 1')
  await s.service.reload()
  checks[0]!.resolve(false)
  await run
  expect(checks).toHaveLength(1)
  const next = s.task(HOURLY).fn()
  await until(() => checks.length === 2) // the new cron still finds its entry
  checks[1]!.resolve(true)
  await until(() => checks.length === 3)
  checks[2]!.resolve(true)
  await next
  expect(lines('error')).toEqual([])
})

// Upstream #5090
test('a podcast put back on its schedule during the check is still checked afterwards', async () => {
  const { s, checks, run } = await emptiedDuringCheck()
  s.sqlite.run('UPDATE podcasts SET autoDownloadEpisodes = 1')
  s.service.checkUpdatePodcastCron(await s.podcastItem())
  for (let i = 0; i < 2; i++) {
    checks[i]!.resolve(false)
    if (i === 0) await until(() => checks.length === 2)
  }
  await run
  expect(s.running()).toEqual([NIGHTLY, HOURLY])
  const next = s.task(HOURLY).fn()
  await until(() => checks.length === 3)
  checks[2]!.resolve(true)
  await next
  expect(lines('error')).toEqual([])
  expect(lines('warn')).toEqual([])
})

// --- stop

test('stop stops every task, and nothing is scheduled afterwards', async () => {
  const s = await setup()
  s.setLibraryCron(s.ids.books, '0 2 * * *')
  s.setPodcastCron(HOURLY)
  await s.service.start()
  expect(s.running()).toHaveLength(3)
  await s.service.stop()
  expect(s.running()).toEqual([])
  // The HTTP server is still up while the background services stop.
  s.service.updateLibraryScanCron(await s.library(s.ids.books))
  s.service.checkUpdatePodcastCron(await s.podcastItem())
  await s.service.reload()
  expect(s.tasks).toHaveLength(3)
})

test('a stop during start or reload schedules nothing afterwards', async () => {
  const s = await setup()
  s.setLibraryCron(s.ids.books, '0 2 * * *')
  const starting = s.service.start()
  await s.service.stop()
  await starting
  expect(s.tasks).toEqual([])

  await s.service.start()
  const reloading = s.service.reload()
  await s.service.stop()
  await reloading
  expect(s.tasks).toHaveLength(2)
  expect(s.running()).toEqual([])
})

test('a library cron that is reading its library while the service stops does not scan', async () => {
  const s = await setup()
  s.setLibraryCron(s.ids.books, '0 2 * * *')
  await s.service.start()
  const firing = s.task('0 2 * * *').fn()
  await s.service.stop()
  await firing
  expect(s.callsOf('scan')).toEqual([])
})

test('stop waits for the running check and does not start the next one', async () => {
  const s = await setup()
  s.setPodcastCron(HOURLY)
  s.addPodcast('second', HOURLY)
  await s.service.start()
  const checks = heldChecks(s)
  void s.task(HOURLY).fn()
  await until(() => checks.length === 1)
  let stopped = false
  const stopping = s.service.stop().then(() => (stopped = true))
  expect(s.running()).toEqual([]) // the tasks stop before the wait
  await Bun.sleep(20)
  expect(stopped).toBe(false)
  checks[0]!.resolve(true)
  await stopping
  expect(checks).toHaveLength(1)
})

test('stop ends a run whose cron was emptied during the check', async () => {
  const { s, checks, run } = await emptiedDuringCheck()
  const stopping = s.service.stop()
  checks[0]!.resolve(false)
  await stopping
  await run
  expect(checks).toHaveLength(1)
})

test('stop waits for a running nightly cleanup', async () => {
  const s = await setup()
  await s.service.start()
  let settle!: () => void
  const sweep = spyOn(s.playbackSessions, 'closeStaleOpenSessions').mockImplementation(() => new Promise<void>((resolve) => (settle = resolve)))
  void s.task(NIGHTLY).fn()
  await until(() => sweep.mock.calls.length === 1)
  let stopped = false
  const stopping = s.service.stop().then(() => (stopped = true))
  await Bun.sleep(20)
  expect(stopped).toBe(false)
  settle()
  await stopping
})

test('stop gives up on a check that never settles', async () => {
  const s = await setup()
  s.setPodcastCron(HOURLY)
  await s.service.start()
  expect(s.service.stopTimeoutMs).toBe(5000)
  s.service.stopTimeoutMs = 50
  const checks = heldChecks(s)
  void s.task(HOURLY).fn()
  await until(() => checks.length === 1)
  const from = performance.now()
  await s.service.stop()
  expect(performance.now() - from).toBeGreaterThanOrEqual(45)
})

test('stop leaves no timer: the process exits on its own, also when a check settled during the stop', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cron-service-'))
  copyFileSync(FIXTURE_DB, join(dir, 'absdatabase.sqlite'))
  const from = (path: string) => JSON.stringify(resolve(import.meta.dir, path))
  // The real scheduler and wiring: `background.cron` as `index.ts` starts it. The 5 s bound of `stop()` shows in the time to exit if its timer is left.
  const script = `
    import { buildDeps } from ${from('../../src/composition')}
    import { loadConfig } from ${from('../../src/config')}
    const dir = ${JSON.stringify(dir)}
    const deps = await buildDeps(loadConfig({ CONFIG_PATH: dir, METADATA_PATH: dir + '/metadata', SQLITE_CUSTOM_LIB_PATH: process.env.SQLITE_CUSTOM_LIB_PATH }))
    deps.sqlite.run("UPDATE podcasts SET autoDownloadEpisodes = 1, autoDownloadSchedule = '* * * * * *'")
    deps.sqlite.run("UPDATE libraries SET settings = json_set(settings, '$.autoScanCronExpression', '0 2 * * *')")
    const checking = new Promise((resolve) => {
      deps.ports.podcastDownloads.runEpisodeCheck = () => (resolve(), Bun.sleep(100).then(() => true))
    })
    await deps.background.cron.start()
    await checking
    await deps.background.cron.stop()
    deps.shares.close()
    deps.sqlite.close()
    const stoppedAt = Date.now()
    process.on('exit', () => console.log('RESULT ' + (Date.now() - stoppedAt)))
  `
  try {
    const child = Bun.spawn([process.execPath, '-e', script], { stdout: 'pipe', stderr: 'inherit' })
    const timer = setTimeout(() => child.kill(), 12_000)
    const code = await child.exited
    clearTimeout(timer)
    expect(code).toBe(0)
    const result = (await new Response(child.stdout).text()).split('\n').find((line) => line.startsWith('RESULT '))!
    expect(Number(result.slice(7))).toBeLessThan(1000)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 15_000)
