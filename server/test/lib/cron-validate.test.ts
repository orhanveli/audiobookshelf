import { describe, expect, test } from 'bun:test'
import { convertExpression, cronValidate } from '../../src/lib/cron-validate'

// @ts-expect-error legacy CommonJS, no types
const legacy = (await import('../../../legacy/server/libs/nodeCron')).default as { validate(expression: string): boolean }
const legacyConvert = require('../../../legacy/server/libs/nodeCron/convert-expression') as (expression: string) => string

describe('cronValidate', () => {
  test('valid and invalid expressions', () => {
    expect(cronValidate('*/5 * * * *')).toBe(true)
    expect(cronValidate('0 0 * * 1-5')).toBe(true)
    expect(cronValidate('61 * * * *')).toBe(false)
    expect(cronValidate('* * *')).toBe(false)
  })

  // Legacy expands a range before it checks it, so `0-4000000000` never returns. Bounds are checked first here.
  test.each([
    '0-4000000000 * * * *', '* 0-4000000000 * * *', '* * 0-4000000000 * *', '* * * 1-4000000000 *', '* * * * 0-4000000000', '0-4000000000 * * * * *',
    '0-99999999999999999999 * * * *', '*/5 1-4000000000/2 * * *', '* * * * * * 0-4000000000'
  ])('a huge range is answered at once: %j', (expression) => {
    const start = performance.now()
    const answer = cronValidate(expression)
    expect(performance.now() - start).toBeLessThan(100)
    // the last case has a valid sixth field and a seventh one legacy never checks
    expect(answer).toBe(expression === '* * * * * * 0-4000000000')
  })
  test.each([
    ['0-59 * * * *', true], ['0-60 * * * *', false], ['* 0-23 * * *', true], ['* 0-24 * * *', false], ['* * 1-31 * *', true],
    ['* * 0-31 * *', false], ['* * * 1-12 *', true], ['* * * 0-12 *', false], ['* * * 1-13 *', false], ['* * * * 0-7', true], ['* * * * 0-8', false],
    ['0-59 0-59 0-23 1-31 1-12 0-7', true], ['0-60 0-59 0-23 1-31 1-12 0-7', false], ['5-1 * * * *', true], ['5-100 * * * *', false]
  ])('range endpoints are checked against the field bounds: %j -> %p', (expression, expected) => {
    expect(cronValidate(expression)).toBe(expected)
  })

  // The oracle is legacy's own `validate`: names, ranges, steps, six fields, junk and the odd cases it lets through.
  test.each([
    '* * * * *', '* * * * * *', '0 0 * * 0', '0 0 * * 7', '0 0 * * 8', '0 0 1 1 *', '0 0 0 * *', '0 0 32 * *', '0 0 * 13 *', '0 24 * * *', '60 * * * *',
    '0 0 * jan *', '0 0 * January,Sep *', '0 0 * * mon', '0 0 * * Monday,Sat', '0 0 * * fri-sun', '0 0 * foo *', '1-5 * * * *', '5-1 * * * *',
    '*/0 * * * *', '*/a * * * *', '1,2,3 * * * *', '1,,3 * * * *', '1/5 * * * *', '10-20/5 * * * *', '1-5/0 * * * *', '1-5/a * * * *', '1-5/2b * * * *', '*/15 */2 * * *', '  0   0 * * *  ', '0 0 * * * * *',
    '', ' ', 'abc', '@daily', '- - - - -', '-1 * * * *', '1.5 * * * *', '0 0 * * 1-5,0', '0 0 1-31/2 * *', '0 0 * 1-12 *', '0 0 * 0-12 *', '0 0 * * 0-7', '0 0 * * 1-7', '0 0 * * 7/2', '0 0 * * 1,7/2', '0 0 * * 07', '0 0 * * 17', '0 0 * * 7,7',
    '* * * * * 1', '99 99 99 99 99 99', '0 0,12 * * *', '0 */6 * * *', 'a b c d e'
  ])('same answer as legacy node-cron: %j', (expression) => {
    expect(cronValidate(expression)).toBe(legacy.validate(expression))
  })
})

// Upstream #5453: such a step leaves the start of the range; in the week-day field legacy also turns a step of 7 into 0.
test.each(['10-20/30 * * * *', '* * * * 1-5/7', '* * * * */7'])('a step larger than its range: legacy invalid, port valid: %j', (expression) => {
  expect(legacy.validate(expression)).toBe(false)
  expect(cronValidate(expression)).toBe(true)
})

// Documented deviation (porting/foundation.md): legacy lets a step filter out-of-range values after expanding the range; the port rejects the endpoint.
test.each(['0-61/7 * * * *', '* 0-24/5 * * *', '* * 1-32/5 * *', '* * * 1-13/2 *', '* * * * 0-8/3'])('out-of-range endpoint with a step: legacy valid, port invalid: %j', (expression) => {
  expect(legacy.validate(expression)).toBe(true)
  expect(cronValidate(expression)).toBe(false)
})

// Upstream #5453: every week-day range `a-b`, with the days it runs on (0 is Sunday). Sunday is 7 at the end of a range and 0 at its
// start. Other ranges over the end of the week (`fri-mon`) are read backwards (Monday to Friday), as in legacy.
describe('week-day ranges', () => {
  const daysOf = (convert: (expression: string) => string, field: string) => [...new Set(convert(`0 0 * * ${field}`).split(' ')[5]!.split(',').map((day) => Number(day) % 7))].sort().join('')
  // rows: a, columns: b, both 0 to 7
  const DAYS = [
    ['0', '01', '012', '0123', '01234', '012345', '0123456', '0123456'],
    ['0123456', '1', '12', '123', '1234', '12345', '123456', '0123456'],
    ['023456', '12', '2', '23', '234', '2345', '23456', '023456'],
    ['03456', '123', '23', '3', '34', '345', '3456', '03456'],
    ['0456', '1234', '234', '34', '4', '45', '456', '0456'],
    ['056', '12345', '2345', '345', '45', '5', '56', '056'],
    ['06', '123456', '23456', '3456', '456', '56', '6', '06'],
    ['0', '01', '012', '0123', '01234', '012345', '0123456', '0']
  ]
  const SHORT = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
  const LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
  const table = (names: string[]) => names.flatMap((a, i) => names.map((b, j): [string, string] => [`${a}-${b}`, DAYS[i]![j]!]))
  const numbers = table(['0', '1', '2', '3', '4', '5', '6', '7'])

  test.each([...numbers, ...table(SHORT), ...table(LONG)])('%s runs on %s', (range, days) => {
    expect(daysOf(convertExpression, range)).toBe(days)
    expect(cronValidate(`0 0 * * ${range}`)).toBe(true)
  })

  test('only these ranges run on other days than in legacy (the release note names them)', () => {
    const moved = (ranges: Array<[string, string]>) => ranges.filter(([range, days]) => daysOf(legacyConvert, range) !== days).map(([range]) => range)
    expect(moved(numbers)).toEqual(['0-7', '1-0', '1-7', '2-0', '2-7', '3-0', '3-7', '4-0', '4-7', '5-0', '5-7', '6-0', '6-7', '7-7'])
    expect(moved(table(SHORT))).toEqual(['mon-sun', 'tue-sun', 'wed-sun', 'thu-sun', 'fri-sun', 'sat-sun'])
  })

  test.each([
    ['5-0/2', '05'], ['7-5/2', '024'], ['mon-sun/2', '0135'], ['fri-sun,3', '0356'], ['07-05', '012345'], ['5-00', '056']
  ])('with a step, in a list, with a leading zero: %s runs on %s', (field, days) => {
    expect(daysOf(convertExpression, field)).toBe(days)
  })

  test('0 at the end of a range is Sunday in the week-day field only', () => {
    expect(convertExpression('5-0 5-0 * * *').split(' ').slice(1, 3)).toEqual(['0,1,2,3,4,5', '0,1,2,3,4,5'])
  })
})

// Upstream #5453: in a list, a step after a range or `*` applies to its own part only. Expected values are written out by hand; the last
// column is what legacy runs, for the release note (null: legacy refuses it).
describe('lists with steps', () => {
  const FIELDS = ['second', 'minute', 'hour', 'day', 'month', 'weekDay'] as const
  const valuesOf = (convert: (expression: string) => string, field: (typeof FIELDS)[number], part: string) => {
    const expression = FIELDS.map((name) => (name === field ? part : '*')).join(' ')
    return [...new Set(convert(expression).split(' ')[FIELDS.indexOf(field)]!.split(',').map(Number))].sort((a, b) => a - b)
  }
  const upTo = (last: number) => Array.from({ length: last + 1 }, (_, i) => i)

  test.each([
    ['minute', '*/20,*/30', [0, 20, 30, 40], [0, 30]],
    ['minute', '*/30,*/20', [0, 20, 30, 40], [0, 20, 40]],
    ['second', '*/20,*/30', [0, 20, 30, 40], [0, 30]],
    ['hour', '*/8,*/12,5', [0, 5, 8, 12, 16], null],
    ['day', '*/15,*/20', [1, 16, 21, 31], [20]],
    ['month', '*/6,*/4', [1, 5, 7, 9], [4, 8, 12]],
    ['weekDay', '*/3,*/2', [0, 2, 3, 4, 6], [0, 2, 4, 6]],
    ['minute', '*/20,*', upTo(59), null],
    ['minute', '8,10-20/5', [8, 10, 15, 20], [10, 15, 20]],
    ['hour', '9,*/6', [0, 6, 9, 12, 18], [0, 6, 12, 18]],
    ['minute', '*/15,5', [0, 5, 15, 30, 45], upTo(59)],
    ['hour', '*/6,9', [0, 6, 9, 12, 18], upTo(23)],
    ['hour', '1-5/2,8', [1, 3, 5, 8], [1, 2, 3, 4, 5, 8]],
    ['hour', '1-5/2,10-20/5', [1, 3, 5, 10, 15, 20], [5, 10, 15, 20]],
    ['minute', '10-3/5', [3, 8], [5, 10]]
  ] as Array<[(typeof FIELDS)[number], string, number[], number[] | null]>)('%s %s', (field, part, expected, inLegacy) => {
    const expression = FIELDS.map((name) => (name === field ? part : '*')).join(' ')
    expect(valuesOf(convertExpression, field, part)).toEqual(expected)
    expect(cronValidate(expression)).toBe(true)
    expect(legacy.validate(expression)).toBe(inLegacy !== null)
    if (inLegacy) expect(valuesOf(legacyConvert, field, part)).toEqual(inLegacy)
  })

  test.each(['** * * * *', '*5 * * * *', '5,** * * * *', '*,, * * * *'])('a stray `*` gets the same answer as in legacy: %j', (expression) => {
    expect(cronValidate(expression)).toBe(legacy.validate(expression))
  })
})
