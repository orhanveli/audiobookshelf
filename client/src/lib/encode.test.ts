import { expect, test } from 'vitest'
import { decode, encode } from './encode'

test('encode/decode round-trips multibyte text', () => {
  const text = 'Séries – 日本語'
  expect(decode(encode(text))).toBe(text)
})

test('decode never throws on a truncated or hand-edited value (legacy Buffer dropped bad characters)', () => {
  expect(decode(btoa('Fantasy').slice(0, 7))).toBeTypeOf('string')
  expect(decode('!!!')).toBe('')
  expect(decode(btoa('abc').replace('YWJj', 'YW*Jj'))).toBe('abc')
})

test('decode drops a lone trailing base64 character (length % 4 === 1) instead of throwing', () => {
  expect(decode('QUJDR')).toBe('ABC')
  expect(decode('Q')).toBe('')
  expect(decode('QUJDREVGR')).toBe('ABCDEF')
})
