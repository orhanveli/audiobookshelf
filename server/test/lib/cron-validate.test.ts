import { describe, expect, test } from 'bun:test'
import { cronValidate } from '../../src/lib/cron-validate'

// @ts-expect-error legacy CommonJS, no types
const legacy = (await import('../../../legacy/server/libs/nodeCron')).default as { validate(expression: string): boolean }

describe('cronValidate', () => {
  test('valid and invalid expressions', () => {
    expect(cronValidate('*/5 * * * *')).toBe(true)
    expect(cronValidate('0 0 * * 1-5')).toBe(true)
    expect(cronValidate('61 * * * *')).toBe(false)
    expect(cronValidate('* * *')).toBe(false)
  })

  // The oracle is legacy's own `validate`: names, ranges, steps, six fields, junk and the odd cases it lets through.
  test.each([
    '* * * * *', '* * * * * *', '0 0 * * 0', '0 0 * * 7', '0 0 * * 8', '0 0 1 1 *', '0 0 0 * *', '0 0 32 * *', '0 0 * 13 *', '0 24 * * *', '60 * * * *',
    '0 0 * jan *', '0 0 * January,Sep *', '0 0 * * mon', '0 0 * * Monday,Sat', '0 0 * * fri-sun', '0 0 * foo *', '1-5 * * * *', '5-1 * * * *',
    '*/0 * * * *', '*/a * * * *', '1,2,3 * * * *', '1,,3 * * * *', '1/5 * * * *', '10-20/5 * * * *', '*/15 */2 * * *', '  0   0 * * *  ', '0 0 * * * * *',
    '', ' ', 'abc', '@daily', '- - - - -', '-1 * * * *', '1.5 * * * *', '0 0 * * 1-5,0', '0 0 1-31/2 * *', '0 0 * 1-12 *', '0 0 * 0-12 *', '0 0 * * 0-7',
    '* * * * * 1', '99 99 99 99 99 99', '0 0,12 * * *', '0 */6 * * *', 'a b c d e'
  ])('same answer as legacy node-cron: %j', (expression) => {
    expect(cronValidate(expression)).toBe(legacy.validate(expression))
  })
})
