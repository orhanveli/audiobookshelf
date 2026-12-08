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
