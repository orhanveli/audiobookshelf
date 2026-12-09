import { describe, expect, test } from 'bun:test'
import type { UserRow } from '../../src/db/schema'
import { canAccessLibrary } from '../../src/auth/library-access'

const user = (permissions: unknown) => ({ permissions }) as UserRow

describe('canAccessLibrary (legacy User.checkCanAccessLibrary)', () => {
  test('accessAllLibraries wins over the list', () => {
    expect(canAccessLibrary(user({ accessAllLibraries: true, librariesAccessible: [] }), 'a')).toBe(true)
  })
  test('otherwise only listed libraries; an empty or missing list means none', () => {
    expect(canAccessLibrary(user({ accessAllLibraries: false, librariesAccessible: ['a'] }), 'a')).toBe(true)
    expect(canAccessLibrary(user({ accessAllLibraries: false, librariesAccessible: ['a'] }), 'b')).toBe(false)
    expect(canAccessLibrary(user({ accessAllLibraries: false, librariesAccessible: [] }), 'a')).toBe(false)
    expect(canAccessLibrary(user({ accessAllLibraries: false }), 'a')).toBe(false)
    expect(canAccessLibrary(user(null), 'a')).toBe(false)
  })
})
