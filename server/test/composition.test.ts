import { Database } from 'bun:sqlite'
import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as areas from '../src/areas'
import { idleService } from '../src/background'
import { buildDeps } from '../src/composition'
import { loadConfig } from '../src/config'
import { LongTimeout } from '../src/lib/long-timeout'
import * as real from '../src/ports/real'
import { FIXTURE_DB } from './auth/helpers'

let dir: string
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'abs-composition-'))
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

test('startup sweeps leftover upload temp files and logs the outbound filter mode', async () => {
  const tmp = join(dir, 'metadata', 'tmp')
  mkdirSync(tmp, { recursive: true })
  writeFileSync(join(tmp, 'tmp-1-100'), 'x')
  writeFileSync(join(tmp, 'comic.cbz'), 'x')
  const info = spyOn(console, 'info').mockImplementation(() => {})
  const config = loadConfig({ CONFIG_PATH: dir, METADATA_PATH: join(dir, 'metadata'), SQLITE_CUSTOM_LIB_PATH: process.env.SQLITE_CUSTOM_LIB_PATH, SSRF_REQUEST_FILTER_WHITELIST: 'a.lan, b.lan' })
  const deps = await buildDeps(config)
  deps.sqlite.close()
  const lines = info.mock.calls.map((call) => call[1])
  info.mockRestore()
  expect(existsSync(join(tmp, 'tmp-1-100'))).toBe(false)
  expect(existsSync(join(tmp, 'comic.cbz'))).toBe(true)
  expect(lines).toContain('[Server] SSRF Request Filter Whitelisting: a.lan,b.lan')
})

test('a startup failure after the share registry loaded clears its expiry timers (no removal against the closed DB)', async () => {
  const failDir = mkdtempSync(join(tmpdir(), 'abs-composition-fail-'))
  copyFileSync(FIXTURE_DB, join(failDir, 'absdatabase.sqlite'))
  const raw = new Database(join(failDir, 'absdatabase.sqlite'))
  const id = crypto.randomUUID()
  // Far enough ahead that a slow machine still loads the share before it expires.
  const expiresAt = Date.now() + 2000
  raw.run(`INSERT INTO mediaItemShares (id, mediaItemId, mediaItemType, slug, expiresAt, createdAt, updatedAt) VALUES ('${id}', 'x', 'book', 'soon', '${new Date(expiresAt).toISOString().replace('T', ' ').replace('Z', ' +00:00')}', datetime('now'), datetime('now'))`)
  raw.close()
  const spies = [spyOn(console, 'info').mockImplementation(() => {}), spyOn(console, 'error').mockImplementation(() => {})]
  const cleared = spyOn(LongTimeout.prototype, 'clear')
  const failing = spyOn(areas, 'initAreas').mockRejectedValue(new Error('area init failed'))
  const config = loadConfig({ CONFIG_PATH: failDir, METADATA_PATH: join(failDir, 'metadata'), SQLITE_CUSTOM_LIB_PATH: process.env.SQLITE_CUSTOM_LIB_PATH })
  try {
    await expect(buildDeps(config)).rejects.toThrow('area init failed')
    // The share was scheduled (so there was a timer to leave behind), and the error path cleared it.
    expect(spies[0]!.mock.calls.map((c) => c[1])).toContainEqual(expect.stringContaining(`[ShareManager] Scheduled media item share "${id}"`))
    expect(cleared).toHaveBeenCalledTimes(1)
    await Bun.sleep(expiresAt + 200 - Date.now())
    // Unfixed, the timer fires against the closed DB and logs a failed removal.
    expect(spies[1]!.mock.calls.map((c) => c[1])).not.toContain(`[ShareManager] Failed to remove expired media item share "${id}"`)
  } finally {
    failing.mockRestore()
    cleared.mockRestore()
    for (const spy of spies) spy.mockRestore()
    rmSync(failDir, { recursive: true, force: true })
  }
})

// A child process, so a handle `buildDeps` leaves open (timer, engine heartbeat, child) shows as a process that does not exit.
test('buildDeps starts nothing: a socket connect to an app served from its deps gets no connect without afterListen, and the process exits by itself; deps.media is the FfmpegRunner', async () => {
  const startDir = mkdtempSync(join(tmpdir(), 'abs-composition-start-'))
  copyFileSync(FIXTURE_DB, join(startDir, 'absdatabase.sqlite'))
  try {
    const child = Bun.spawn(['bun', join(import.meta.dir, 'helpers/start-nothing.ts'), startDir], { stdout: 'pipe', stderr: 'pipe' })
    const exited = await Promise.race([child.exited, Bun.sleep(10_000).then(() => 'timeout' as const)])
    if (exited === 'timeout') child.kill('SIGKILL')
    const stdout = await new Response(child.stdout).text()
    expect([exited, stdout.split('\n').find((line) => line.startsWith('RESULT '))]).toEqual([0, 'RESULT {"connected":false,"media":true}'])
  } finally {
    rmSync(startDir, { recursive: true, force: true })
  }
}, 20_000) // above the 10 s exit limit (Bun's default test timeout is 5 s)

test("buildDeps fails at start-up when the binaries or sockets slot is not SH's own service", async () => {
  const createPorts = real.createPorts
  for (const [slot, message] of [
    ['binaries', 'background.binaries must be the FfmpegRunner'],
    ['sockets', 'background.sockets must be the SocketService']
  ] as const) {
    const wrongDir = mkdtempSync(join(tmpdir(), 'abs-composition-wiring-'))
    const spies = [spyOn(console, 'info').mockImplementation(() => {}), spyOn(console, 'error').mockImplementation(() => {})]
    const wired = spyOn(real, 'createPorts').mockImplementation((ctx) => {
      const created = createPorts(ctx)
      return { ...created, background: { ...created.background, [slot]: idleService } }
    })
    try {
      const config = loadConfig({ CONFIG_PATH: wrongDir, METADATA_PATH: join(wrongDir, 'metadata'), SQLITE_CUSTOM_LIB_PATH: process.env.SQLITE_CUSTOM_LIB_PATH })
      await expect(buildDeps(config)).rejects.toThrow(message)
    } finally {
      wired.mockRestore()
      for (const spy of spies) spy.mockRestore()
      rmSync(wrongDir, { recursive: true, force: true })
    }
  }
})
