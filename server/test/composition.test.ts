import { Database } from 'bun:sqlite'
import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as areas from '../src/areas'
import { buildDeps } from '../src/composition'
import { loadConfig } from '../src/config'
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
  raw.run(`INSERT INTO mediaItemShares (id, mediaItemId, mediaItemType, slug, expiresAt, createdAt, updatedAt) VALUES ('${id}', 'x', 'book', 'soon', datetime('now', '+1 seconds'), datetime('now'), datetime('now'))`)
  raw.run(`UPDATE mediaItemShares SET expiresAt = strftime('%Y-%m-%d %H:%M:%f', 'now', '+0.1 seconds') || ' +00:00' WHERE id = '${id}'`)
  raw.close()
  const spies = [spyOn(console, 'info').mockImplementation(() => {}), spyOn(console, 'error').mockImplementation(() => {})]
  const failing = spyOn(areas, 'initAreas').mockRejectedValue(new Error('area init failed'))
  const config = loadConfig({ CONFIG_PATH: failDir, METADATA_PATH: join(failDir, 'metadata'), SQLITE_CUSTOM_LIB_PATH: process.env.SQLITE_CUSTOM_LIB_PATH })
  try {
    await expect(buildDeps(config)).rejects.toThrow('area init failed')
    await Bun.sleep(300)
    // Unfixed, the timer fires against the closed DB and logs a failed removal.
    expect(spies[1]!.mock.calls.map((c) => c[1])).not.toContain(`[ShareManager] Failed to remove expired media item share "${id}"`)
  } finally {
    failing.mockRestore()
    for (const spy of spies) spy.mockRestore()
    rmSync(failDir, { recursive: true, force: true })
  }
})
