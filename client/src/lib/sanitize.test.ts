import { expect, test } from 'vitest'
import { sanitizeFilename, sanitizeSlug } from './sanitize'

// Expected values were produced by running the legacy functions (legacy/client/plugins/init.client.js) in Node.
test('replaces the first colon only', () => {
  expect(sanitizeFilename('Book: Part 1: Two.m4b')).toBe('Book - Part 1 Two.m4b')
  expect(sanitizeFilename('Book: Part', '_')).toBe('Book_ Part')
})

test('reserved names, illegal and control characters', () => {
  expect(sanitizeFilename('con.txt')).toBe('')
  expect(sanitizeFilename('...')).toBe('')
  expect(sanitizeFilename('a/b?c<d>e\\f*g|h"i.mp3')).toBe('abcdefghi.mp3')
  expect(sanitizeFilename('a\u0001b\u0085c\nd\re  f. ')).toBe('abcde f')
})

test('a long multibyte name is trimmed to 255 UTF-16 bytes and keeps its extension', () => {
  const result = sanitizeFilename('é'.repeat(150) + '漢'.repeat(150) + '.epub')
  expect(result).toBe('é'.repeat(122) + '.epub')
  // UTF-16 byte counting (legacy Buffer.byteLength(_, 'utf16le')), not UTF-8: 100 CJK chars fit.
  expect(sanitizeFilename('漢'.repeat(100) + '.m4b')).toBe('漢'.repeat(100) + '.m4b')
})

test('non-string -> false', () => {
  expect(sanitizeFilename(null)).toBe(false)
})

test('sanitizeSlug', () => {
  expect(sanitizeSlug('  Héllo Wörld: A.B/C_d  ')).toBe('hello-world-a-b-c_d')
  expect(sanitizeSlug('')).toBe('')
})
