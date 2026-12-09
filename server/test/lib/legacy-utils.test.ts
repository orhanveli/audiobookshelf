import { expect, test } from 'bun:test'
import { isUUID, toNumber } from '../../src/lib/legacy-utils'

test('toNumber: a number-like value as a number, else the fallback (null is the fallback, an empty string is 0)', () => {
  expect(toNumber('12')).toBe(12)
  expect(toNumber(' 3 ', null)).toBe(3)
  expect(toNumber('', null)).toBe(0)
  expect(toNumber('abc', 10)).toBe(10)
  expect(toNumber(undefined, null)).toBeNull()
  expect(toNumber(null, 5)).toBe(5)
  expect(toNumber('x')).toBe(0)
})

test('isUUID is uuid@8.3.2 validate: versions 1-5 and the nil uuid', () => {
  expect(isUUID('00000000-0000-4000-8000-000000000000')).toBe(true)
  expect(isUUID('00000000-0000-0000-0000-000000000000')).toBe(true)
  expect(isUUID('00000000-0000-6000-8000-000000000000')).toBe(false)
  expect(isUUID(['00000000-0000-4000-8000-000000000000'])).toBe(false)
})
