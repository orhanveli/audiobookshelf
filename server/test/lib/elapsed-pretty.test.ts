import { expect, test } from 'bun:test'
import { elapsedPretty } from '../../src/lib/elapsed-pretty'

test('elapsedPretty follows legacy utils/index.js', () => {
  expect(elapsedPretty(0.25)).toBe('250 ms')
  expect(elapsedPretty(0)).toBe('0 sec')
  expect(elapsedPretty(59.9)).toBe('59 sec')
  expect(elapsedPretty(125)).toBe('2 min')
  expect(elapsedPretty(69 * 60)).toBe('69 min')
  expect(elapsedPretty(70 * 60)).toBe('1 hr 10 min')
  expect(elapsedPretty(25 * 3600 + 60 * 5 * 14)).toBe('1 d 2 hr 10 min')
  expect(elapsedPretty(24 * 3600 + 30 * 60 + 1800)).toBe('1 d 1 hr')
})
