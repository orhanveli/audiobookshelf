import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { FIXTURE_DB, PASSWORDS } from './helpers'
import { hashPassword, verifyPassword } from '../../src/auth/password'

const fixtureHash = (username: string) => {
  const db = new Database(FIXTURE_DB, { readonly: true })
  try {
    return db.query<{ pash: string }, [string]>('SELECT pash FROM users WHERE username = ?').get(username)!.pash
  } finally {
    db.close()
  }
}

// The legacy hasher (vendored bcryptjs), the oracle for what stored hashes look like.
// @ts-expect-error legacy CommonJS, no types
const bcryptjs = (await import('../../../legacy/server/libs/bcryptjs')).default as { hashSync(p: string, rounds: number): string; compareSync(p: string, h: string): boolean }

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
    expect(bcryptjs.compareSync('s3cret', hash)).toBe(true)
  })

  // bcrypt only reads 72 bytes. bcryptjs truncates; Bun pre-hashes longer input, so it must be cut to 72 bytes first.
  const long = {
    'a 100-byte ASCII password': 'p'.repeat(100),
    'an 80-byte UTF-8 password (40 x two-byte chars)': 'ş'.repeat(40),
    'a password cut inside a multi-byte char (71 bytes + 2-byte char)': 'a'.repeat(71) + 'ş' + 'tail',
    // bcryptjs encodes an unpaired surrogate as a 3-byte sequence of the code unit; TextEncoder would write U+FFFD.
    'a password with a lone high surrogate': 'pw\ud800x',
    'a password with a lone low surrogate': 'pw\udc00x',
    'a long password with a lone surrogate before byte 72': 'a'.repeat(60) + '\ud800' + 'b'.repeat(20),
    'a password with a valid surrogate pair (emoji) straddling byte 72': 'a'.repeat(70) + '😀' + 'tail',
    // The 4-byte worst case: occupies bytes 71-74, so n = 75 afterwards (fills the 76-byte buffer in bcryptInput).
    'a password with an emoji starting at UTF-8 byte offset 71': 'a'.repeat(71) + '😀' + 'tail'
  }
  for (const [label, password] of Object.entries(long)) {
    test(`verifies a legacy bcryptjs hash of ${label}`, async () => {
      expect(await verifyPassword(password, bcryptjs.hashSync(password, 8))).toBe(true)
    })
    test(`hashes ${label} so legacy bcryptjs verifies it`, async () => {
      expect(bcryptjs.compareSync(password, await hashPassword(password))).toBe(true)
    })
  }

  test('bytes past 72 do not matter, like bcryptjs; the first 72 still do', async () => {
    const hash = await hashPassword('p'.repeat(72) + 'one')
    expect(await verifyPassword('p'.repeat(72) + 'two', hash)).toBe(true)
    expect(await verifyPassword('q' + 'p'.repeat(71), hash)).toBe(false)
  })
})
