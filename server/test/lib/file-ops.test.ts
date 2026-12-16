import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { copyToExisting, isWritable } from '../../src/lib/file-ops'

// @ts-expect-error legacy CommonJS, no types
const legacy = (await import('../../../legacy/server/utils/fileUtils')).default as {
  isWritable(directory: string): Promise<boolean>
  copyToExisting(src: string, dest: string): Promise<void>
}

let dir: string
let quiet: ReturnType<typeof spyOn>[]
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'abs-file-ops-'))
  quiet = (['log', 'info', 'debug', 'error'] as const).map((m) => spyOn(console, m).mockImplementation(() => {}))
})
// The read-only dir stays empty, so its parent can still remove it.
afterEach(() => {
  for (const s of quiet) s.mockRestore()
  rmSync(dir, { recursive: true, force: true })
})

describe('isWritable', () => {
  test('a writable directory: true, as legacy, and the test file is gone', async () => {
    expect(await isWritable(dir)).toBe(await legacy.isWritable(dir))
    expect(await isWritable(dir)).toBe(true)
    expect(() => statSync(join(dir, 'accessTest'))).toThrow()
  })

  test.skipIf(process.getuid?.() === 0)('a 0o555 directory: false, as legacy', async () => {
    const ro = join(dir, 'ro')
    mkdirSync(ro, { mode: 0o555 })
    chmodSync(ro, 0o555)
    expect(await legacy.isWritable(ro)).toBe(false)
    expect(await isWritable(ro)).toBe(false)
  })

  test('a missing directory: false, as legacy', async () => {
    const missing = join(dir, 'missing')
    expect(await legacy.isWritable(missing)).toBe(false)
    expect(await isWritable(missing)).toBe(false)
  })
})

describe('copyToExisting', () => {
  test("overwrites dest's bytes in place: same inode and mode", async () => {
    const src = join(dir, 'src.bin')
    const dest = join(dir, 'dest.bin')
    writeFileSync(src, 'new bytes')
    writeFileSync(dest, 'old bytes that were longer')
    chmodSync(dest, 0o640)
    const before = statSync(dest)
    await copyToExisting(src, dest)
    const after = statSync(dest)
    expect(readFileSync(dest, 'utf8')).toBe('new bytes')
    expect([after.ino, after.mode]).toEqual([before.ino, before.mode])
  })

  test('a missing src rejects with the same error as legacy and leaves dest as legacy does', async () => {
    const run = async (impl: (s: string, d: string) => Promise<void>, name: string) => {
      const dest = join(dir, `${name}.bin`)
      writeFileSync(dest, 'keep?')
      const error = (await impl(join(dir, 'nope.bin'), dest).catch((e: unknown) => e)) as NodeJS.ErrnoException
      return { code: error.code, syscall: error.syscall, dest: readFileSync(dest, 'utf8') }
    }
    const legacyResult = await run(legacy.copyToExisting, 'legacy')
    expect(legacyResult.code).toBe('ENOENT')
    expect(await run(copyToExisting, 'ours')).toEqual(legacyResult)
  })
})
