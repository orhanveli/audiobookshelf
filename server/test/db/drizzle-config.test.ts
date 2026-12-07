import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'

const root = join(import.meta.dir, '../..')

/** Load drizzle.config.ts in a child process with exactly the given env (it reads process.env at import time). */
async function loadConfig(env: Record<string, string>) {
  const proc = Bun.spawn([process.execPath, '-e', "console.log(JSON.stringify((await import('./drizzle.config.ts')).default))"], {
    cwd: root,
    env: { PATH: process.env.PATH ?? '', ...env },
    stdout: 'pipe',
    stderr: 'pipe'
  })
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  return { out, err, code }
}

describe('drizzle.config.ts', () => {
  test('fails with a clear message when DB_FILE is unset (no silent default to a committed fixture)', async () => {
    const { err, code } = await loadConfig({})
    expect(code).not.toBe(0)
    expect(err).toContain('DB_FILE')
  })

  test('fails when DB_FILE is empty', async () => {
    const { err, code } = await loadConfig({ DB_FILE: '' })
    expect(code).not.toBe(0)
    expect(err).toContain('DB_FILE')
  })

  test('uses DB_FILE as the database url', async () => {
    const { out, code } = await loadConfig({ DB_FILE: '/private/tmp/some-copy.sqlite' })
    expect(code).toBe(0)
    expect(JSON.parse(out).dbCredentials).toEqual({ url: '/private/tmp/some-copy.sqlite' })
  })
})
