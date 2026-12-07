import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { FIXTURE_DB, PASSWORDS } from './helpers'
import { hashPassword, verifyPassword } from '../../src/auth/password'

const fixtureHash = (username: string) => new Database(FIXTURE_DB, { readonly: true }).query<{ pash: string }, [string]>('SELECT pash FROM users WHERE username = ?').get(username)!.pash

describe('verifyPassword', () => {
  test('accepts the fixture bcryptjs ($2a$, cost 8) hash with its password', async () => {
    const hash = fixtureHash('user')
    expect(hash.startsWith('$2a$08$')).toBe(true)
    expect(await verifyPassword(PASSWORDS.user, hash)).toBe(true)
  })

  test('rejects a wrong password', async () => {
    expect(await verifyPassword('nope', fixtureHash('user'))).toBe(false)
    expect(await verifyPassword(PASSWORDS.admin, fixtureHash('user'))).toBe(false)
  })

  test('empty password with no hash is true (passwordless root), anything else without a hash is false', async () => {
    expect(await verifyPassword('', null)).toBe(true)
    expect(await verifyPassword('', '')).toBe(true)
    expect(await verifyPassword('x', null)).toBe(false)
    expect(await verifyPassword('', fixtureHash('user'))).toBe(false)
  })

  test('a malformed stored hash is a failed login, not an exception', async () => {
    expect(await verifyPassword('x', 'not-a-hash')).toBe(false)
  })

  test('hashPassword makes bcrypt cost-8 hashes that legacy bcryptjs and verifyPassword accept', async () => {
    const hash = await hashPassword('s3cret')
    expect(hash).toMatch(/^\$2[aby]\$08\$/)
    expect(await verifyPassword('s3cret', hash)).toBe(true)
    // bcryptjs (legacy) accepts the same hash
    // @ts-expect-error legacy CommonJS, no types
    const bcrypt = (await import('../../../legacy/server/libs/bcryptjs')).default as { compareSync(p: string, h: string): boolean }
    expect(bcrypt.compareSync('s3cret', hash)).toBe(true)
  })
})
