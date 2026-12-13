import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { LogEntry } from '../../src/lib/log-sinks'
import { LogLevel } from '../../src/lib/logger'
import { DailyLogManager } from '../../src/services/admin/daily-log'
import type { SettingsService } from '../../src/services/settings'
import { BASE, login, makeApp, useTempDir } from '../auth/helpers'

let metadata: string
let now: Date
beforeEach(() => {
  metadata = mkdtempSync(join(tmpdir(), 'abs-daily-log-'))
  now = new Date(2026, 11, 8, 23, 59, 0)
})
afterEach(() => rmSync(metadata, { recursive: true, force: true }))

const daily = () => join(metadata, 'logs', 'daily')
const manager = (keep = 7) => new DailyLogManager({ metadataPath: metadata, settings: { serverSettings: { loggerDailyLogsToKeep: keep } } as SettingsService, now: () => now })
const entry = (message: string, level: number = LogLevel.INFO): LogEntry => ({
  timestamp: '2026-12-08 23:59:00.000',
  source: 'x.ts:1',
  message,
  levelName: Object.keys(LogLevel).find((k) => LogLevel[k as keyof typeof LogLevel] === level)!,
  level
})
const lines = (file: string) =>
  readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as LogEntry)
const seed = (...names: string[]) => {
  mkdirSync(daily(), { recursive: true })
  for (const name of names) writeFileSync(join(daily(), name), '')
}

describe('DailyLogManager', () => {
  // The manager logs through the global logger (legacy text); keep the test output clean.
  let info: ReturnType<typeof spyOn>
  beforeEach(() => void (info = spyOn(console, 'info').mockImplementation(() => {})))
  afterEach(() => info.mockRestore())

  test('entries go to logs/daily/<local date>.txt as JSON lines; entries before init are written at init', async () => {
    const m = manager()
    m.logToFile(entry('before init'))
    await m.init()
    m.logToFile(entry('after init'))
    expect(lines(join(daily(), '2026-12-08.txt')).map((e) => e.message)).toEqual(['before init', 'after init'])
    expect(m.getMostRecentCurrentDailyLogs().map((e) => e.message)).toEqual(['before init', 'after init'])
    expect(existsSync(join(metadata, 'logs', 'scans'))).toBe(true)
  })

  test('init deletes the oldest .txt files beyond loggerDailyLogsToKeep; other files stay', async () => {
    seed('2026-12-05.txt', '2026-12-01.txt', '2026-12-03.txt', '2026-12-02.txt', '2026-12-04.txt', 'notes.md')
    await manager(3).init()
    expect(readdirSync(daily()).sort()).toEqual(['2026-12-03.txt', '2026-12-04.txt', '2026-12-05.txt', 'notes.md'])
  })

  test("a bad line in today's file is dropped and the file re-saved", async () => {
    mkdirSync(daily(), { recursive: true })
    const file = join(daily(), '2026-12-08.txt')
    writeFileSync(file, `${JSON.stringify(entry('one'))}\nnot json\n\n${JSON.stringify(entry('two'))}\n`)
    const errors = spyOn(console, 'error').mockImplementation(() => {})
    const logs = spyOn(console, 'log').mockImplementation(() => {})
    const m = manager()
    await m.init()
    errors.mockRestore()
    logs.mockRestore()
    expect(m.getMostRecentCurrentDailyLogs().map((e) => e.message)).toEqual(['one', 'two'])
    expect(readFileSync(file, 'utf8')).toBe(`${JSON.stringify(entry('one'))}\n${JSON.stringify(entry('two'))}\n`)
  })

  test("a line that parses to a falsy JSON value is dropped without re-saving the file, as legacy's filter does", async () => {
    mkdirSync(daily(), { recursive: true })
    const file = join(daily(), '2026-12-08.txt')
    const text = `${JSON.stringify(entry('one'))}\nnull\n0\n${JSON.stringify(entry('two'))}\n`
    writeFileSync(file, text)
    const m = manager()
    await m.init()
    expect(m.getMostRecentCurrentDailyLogs().map((e) => e.message)).toEqual(['one', 'two'])
    expect(readFileSync(file, 'utf8')).toBe(text)
  })

  test("date rollover after a start that created today's file: with more than loggerDailyLogsToKeep names the oldest is removed once", async () => {
    seed('2026-12-01.txt', '2026-12-02.txt')
    const m = manager(2)
    await m.init()
    m.logToFile(entry('day 8'))
    now = new Date(2026, 11, 9, 0, 0, 1)
    m.logToFile(entry('day 9'))
    // The removal is not awaited (legacy); rollovers are a day apart.
    while (existsSync(join(daily(), '2026-12-01.txt'))) await new Promise((r) => setTimeout(r, 5))
    now = new Date(2026, 11, 10, 0, 0, 1)
    m.logToFile(entry('day 10'))
    await new Promise((r) => setTimeout(r, 20))
    expect(readdirSync(daily()).sort()).toEqual(['2026-12-02.txt', '2026-12-08.txt', '2026-12-09.txt', '2026-12-10.txt'])
  })

  test('date rollover after an empty start: as in legacy the new names are not counted, so no rollover removes a file', async () => {
    const m = manager(2)
    await m.init()
    m.logToFile(entry('day 8'))
    for (const day of [9, 10, 11]) {
      now = new Date(2026, 11, day, 0, 0, 1)
      m.logToFile(entry(`day ${day}`))
    }
    expect(readdirSync(daily()).sort()).toEqual(['2026-12-08.txt', '2026-12-09.txt', '2026-12-10.txt', '2026-12-11.txt'])
    expect(lines(join(daily(), '2026-12-11.txt')).map((e) => e.message)).toEqual(['day 11'])
    expect(m.getMostRecentCurrentDailyLogs().map((e) => e.message)).toEqual(['day 11'])
  })

  test('FATAL is also appended to logs/crash_logs.txt, before init too', async () => {
    const m = manager()
    m.logToFile(entry('crash 1', LogLevel.FATAL))
    await m.init()
    m.logToFile(entry('error', LogLevel.ERROR))
    m.logToFile(entry('crash 2', LogLevel.FATAL))
    expect(lines(join(metadata, 'logs', 'crash_logs.txt')).map((e) => e.message)).toEqual(['crash 1', 'crash 2'])
    expect(lines(join(daily(), '2026-12-08.txt')).map((e) => e.message)).toEqual(['crash 1', 'error', 'crash 2'])
  })

  test('getMostRecentCurrentDailyLogs returns the last 5000', async () => {
    const m = manager()
    await m.init()
    for (let i = 0; i < 5002; i++) m.logToFile(entry(String(i)))
    const recent = m.getMostRecentCurrentDailyLogs()
    expect(recent.length).toBe(5000)
    expect(recent[0]!.message).toBe('2')
    expect(recent.at(-1)!.message).toBe('5001')
  })
})

describe('admin area', () => {
  useTempDir()
  // Restored even when an assertion fails, so the spy cannot leak into later tests.
  let init: ReturnType<typeof spyOn> | undefined
  afterEach(() => init?.mockRestore())

  test('startup runs DailyLogManager.init once: old files are gone before the first request, and requests do not run it again', async () => {
    seed(...Array.from({ length: 9 }, (_, i) => `2026-11-0${i + 1}.txt`))
    init = spyOn(DailyLogManager.prototype, 'init')
    const { app } = await makeApp({ env: { METADATA_PATH: metadata } })
    expect(init).toHaveBeenCalledTimes(1)
    expect(readdirSync(daily()).filter((f) => f.startsWith('2026-11'))).toHaveLength(7)
    const token = async (as: 'admin' | 'user') => ((await (await login(app, as)).json()) as { user: { accessToken: string } }).user.accessToken
    const get = async (as: 'admin' | 'user') => app.request(`${BASE}/api/logger-data`, { headers: { authorization: `Bearer ${await token(as)}` } })
    expect((await get('user')).status).toBe(403)
    const res = await get('admin')
    expect(init).toHaveBeenCalledTimes(1)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { currentDailyLogs: LogEntry[] }
    expect(Object.keys(body)).toEqual(['currentDailyLogs'])
    expect(body.currentDailyLogs.find((e) => e.level === LogLevel.ERROR)).toEqual({
      timestamp: expect.stringMatching(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}$/),
      source: expect.stringMatching(/^admin\.ts:\d+$/),
      message: '[MiscController] Non-admin user "user" attempted to get logger data',
      levelName: 'ERROR',
      level: LogLevel.ERROR
    })
  })
})
