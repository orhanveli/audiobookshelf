import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildDeps } from '../src/composition'
import { loadConfig } from '../src/config'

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
