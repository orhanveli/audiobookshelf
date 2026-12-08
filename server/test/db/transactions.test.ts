import { describe, expect, test } from 'bun:test'
import { Glob } from 'bun'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeApp, useTempDir } from '../auth/helpers'

useTempDir()

/** Every transaction the app opens on this connection, by behavior (`deferred` is SQLite's default `BEGIN`). */
function recordTransactions(sqlite: { transaction: (fn: (...args: never[]) => unknown) => any }) {
  const opened: string[] = []
  const original = sqlite.transaction.bind(sqlite)
  sqlite.transaction = (fn) => {
    const tx = original(fn)
    const wrapped: any = (...args: unknown[]) => (opened.push('deferred'), tx(...args))
    for (const behavior of ['deferred', 'immediate', 'exclusive']) wrapped[behavior] = (...args: unknown[]) => (opened.push(behavior), tx[behavior](...args))
    return wrapped
  }
  return opened
}

describe('every write runs in an IMMEDIATE transaction (R10)', () => {
  test('login, refresh rotation, logout, /init and settings save', async () => {
    const { deps } = await makeApp()
    const opened = recordTransactions(deps.sqlite as never)
    const user = (await deps.users.getByUsername('user'))!

    const { refreshToken } = await deps.tokens.createSessionTokens(user, { ip: null })
    const rotated = await deps.tokens.rotateRefreshToken(refreshToken)
    expect('error' in rotated).toBe(false)
    await deps.tokens.invalidateRefreshToken(refreshToken)
    await deps.tokens.invalidateUserSessions(user.id)
    await deps.settings.save()
    expect(opened.length).toBeGreaterThanOrEqual(5)
    expect(new Set(opened)).toEqual(new Set(['immediate']))
  })

  test('createRoot on an empty database', async () => {
    const { deps } = await makeApp({ fixture: false })
    const opened = recordTransactions(deps.sqlite as never)
    expect(await deps.users.createRoot({ username: 'root', pash: '', token: async () => 't' })).toBe(true)
    expect(await deps.users.createRoot({ username: 'again', pash: '', token: async () => 't' })).toBe(false)
    expect(opened).toEqual(['immediate', 'immediate'])
  })
})

describe('one idiom', () => {
  // PORTING step 6: `db.transaction(fn, { behavior: 'immediate' })`. A raw `sqlite.transaction(...)` is a second idiom.
  test('no source file opens a raw bun:sqlite transaction', () => {
    const offenders: string[] = []
    for (const file of new Glob('**/*.ts').scanSync(join(import.meta.dir, '../../src'))) {
      if (/\bsqlite\s*\.\s*transaction\s*\(/.test(readFileSync(join(import.meta.dir, '../../src', file), 'utf8'))) offenders.push(file)
    }
    expect(offenders).toEqual([])
  })
})
