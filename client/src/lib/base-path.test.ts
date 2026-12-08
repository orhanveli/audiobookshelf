import { describe, expect, test } from 'vitest'
import { normalizeBasePath } from './base-path'

// Same cases as server/test/config.test.ts "ROUTER_BASE_PATH (legacy normalizeBasePath)".
describe('normalizeBasePath', () => {
  test.each([
    ['', ''],
    ['/', ''],
    ['   ', ''],
    ['abs/', '/abs'],
    ['/abs/', '/abs'],
    ['/abs', '/abs'],
    ['  abs  ', '/abs']
  ])('%j -> %j', (input, expected) => expect(normalizeBasePath(input)).toBe(expected))

  test('undefined and null -> empty', () => {
    expect(normalizeBasePath(undefined)).toBe('')
    expect(normalizeBasePath(null)).toBe('')
  })
})
