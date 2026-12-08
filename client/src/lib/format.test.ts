import { describe, expect, test } from 'vitest'
import { bytesPretty, elapsedPretty, elapsedPrettyExtended, secondsToTimestamp } from './format'

const dhms = ([d, h, m, s]: readonly number[]) => s + m * 60 + h * 3600 + d * 86400

// Every assertion of legacy/client/cypress/tests/utils/ElapsedPrettyExtended.cy.js.
describe('elapsedPrettyExtended', () => {
  test('defaults: useDays=true, showSeconds=true', () => {
    const s = dhms([0, 25, 1, 5])
    expect(elapsedPrettyExtended(s)).toBe('1d 1h 1m 5s')
    expect(elapsedPrettyExtended(s, false)).toBe('25h 1m 5s')
    expect(elapsedPrettyExtended(s, false, false)).toBe('25h 1m')
  })

  test.each([
    [[0, 0, 0, 0], ''],
    [[0, 1, 0, 1], '1h 1s'],
    [[0, 25, 0, 1], '25h 1s']
  ] as const)('useDays=false showSeconds=true %j -> %j', (t, expected) => expect(elapsedPrettyExtended(dhms(t), false, true)).toBe(expected))

  test.each([
    [[0, 0, 0, 0], ''],
    [[0, 1, 0, 1], '1h 1s'],
    [[0, 25, 0, 1], '1d 1h 1s']
  ] as const)('useDays=true showSeconds=true %j -> %j', (t, expected) => expect(elapsedPrettyExtended(dhms(t), true, true)).toBe(expected))

  test.each([
    [[0, 0, 0, 0], ''],
    [[0, 1, 0, 0], '1h'],
    [[0, 1, 0, 1], '1h'],
    [[0, 1, 1, 0], '1h 1m'],
    [[0, 25, 0, 0], '1d 1h'],
    [[0, 25, 0, 1], '1d 1h'],
    [[2, 0, 0, 0], '2d']
  ] as const)('useDays=true showSeconds=false %j -> %j', (t, expected) => expect(elapsedPrettyExtended(dhms(t), true, false)).toBe(expected))

  test.each([
    [[0, 0, 0, 1], '1s'],
    [[0, 0, 0, 29.9], '30s'],
    [[0, 0, 0, 30], '30s'],
    [[0, 0, 0, 30.1], '30s'],
    [[0, 0, 0, 59.4], '59s'],
    [[0, 0, 0, 59.5], '1m'],
    [[0, 0, 59, 29], '59m 29s'],
    [[0, 0, 59, 30], '59m 30s'],
    [[0, 0, 59, 59.5], '1h'],
    [[0, 23, 59, 29], '23h 59m 29s'],
    [[0, 23, 59, 30], '23h 59m 30s'],
    [[0, 23, 59, 59.5], '1d'],
    [[44, 23, 59, 30], '44d 23h 59m 30s']
  ] as const)('rounding useDays=true showSeconds=true %j -> %j', (t, expected) => expect(elapsedPrettyExtended(dhms(t), true, true)).toBe(expected))

  test.each([
    [[0, 0, 0, 1], ''],
    [[0, 0, 0, 29.9], ''],
    [[0, 0, 0, 30], ''],
    [[0, 0, 0, 30.1], ''],
    [[0, 0, 0, 59.4], ''],
    [[0, 0, 0, 59.5], '1m'],
    [[0, 0, 1, 29.5], '2m'],
    [[0, 0, 59, 29], '59m'],
    [[0, 0, 59, 30], '1h'],
    [[0, 0, 59, 59.5], '1h'],
    [[0, 23, 59, 29], '23h 59m'],
    [[0, 23, 59, 30], '1d'],
    [[0, 23, 59, 59.5], '1d'],
    [[44, 23, 59, 30], '45d']
  ] as const)('rounding useDays=true showSeconds=false %j -> %j', (t, expected) => expect(elapsedPrettyExtended(dhms(t), true, false)).toBe(expected))

  for (const [useDays, showSeconds] of [
    [true, true],
    [true, false],
    [false, true],
    [false, false]
  ]) {
    test.each([null, undefined, 0, 0.49])(`empty value %j (useDays=${useDays}, showSeconds=${showSeconds}) -> ''`, (input) => expect(elapsedPrettyExtended(input, useDays, showSeconds)).toBe(''))
  }
})

// Expected values below were produced by running the legacy functions (legacy/client/plugins/utils.js) in Node.
describe('bytesPretty', () => {
  test.each([
    [0, '0 Bytes'],
    [1, '1 Bytes'],
    [999, '999 Bytes'],
    [1000, '1 KB'],
    [1536000, '1.54 MB'],
    [123456789012, '123.46 GB']
  ])('%j -> %j', (input, expected) => expect(bytesPretty(input)).toBe(expected))
})

describe('secondsToTimestamp', () => {
  test.each([
    [0, '0:00'],
    [5.7, '0:05'],
    [59, '0:59'],
    [3661, '1:01:01'],
    [3600.4, '1:00:00'],
    [86399.9, '23:59:59']
  ])('%j -> %j', (input, expected) => expect(secondsToTimestamp(input)).toBe(expected))

  test('flags', () => {
    // Legacy printed .750 for 3661.25 (it subtracted the whole input from the remaining seconds); fixed, see the ledger.
    expect(secondsToTimestamp(3661.25, true)).toBe('1:01:01.250')
    expect(secondsToTimestamp(65.5, true)).toBe('1:05.500')
    expect(secondsToTimestamp(5.25, true)).toBe('0:05.250')
    expect(secondsToTimestamp(65, false, true)).toBe('00:01:05')
  })
})

describe('elapsedPretty', () => {
  test.each([
    [0.5, '0 sec'],
    [45, '45 sec'],
    [60, '1 min'],
    [4199, '69 min'],
    [4200, '1 hr 10 min'],
    [7260, '2 hr 1 min']
  ])('%j -> %j', (input, expected) => expect(elapsedPretty(input)).toBe(expected))

  test('flags', () => {
    expect(elapsedPretty(7260, true)).toBe('2 hours 1 minute')
    expect(elapsedPretty(0.25, false, true)).toBe('250 ms')
  })
})
