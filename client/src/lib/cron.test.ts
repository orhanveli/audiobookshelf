import { afterEach, describe, expect, test, vi } from 'vitest'
import { getNextScheduledDate, parseCronExpression } from './cron'

describe('parseCronExpression', () => {
  // The interval presets legacy CronExpressionBuilder offers, plus the every-minute pattern legacy also names.
  test.each([
    ['0 */12 * * *', 'Every 12 hours'],
    ['0 */6 * * *', 'Every 6 hours'],
    ['0 */2 * * *', 'Every 2 hours'],
    ['0 * * * *', 'Every hour'],
    ['*/30 * * * *', 'Every 30 minutes'],
    ['*/15 * * * *', 'Every 15 minutes'],
    ['* * * * *', 'Every minute']
  ])('%s -> %s', (expression, description) => expect(parseCronExpression(expression)).toEqual({ description }))

  test('daily and weekly schedules', () => {
    expect(parseCronExpression('0 1 * * *')).toEqual({ description: 'Run every day at 1:00' })
    expect(parseCronExpression('5 13 * * 1,3')).toEqual({ description: 'Run every Monday, Wednesday at 13:05' })
  })

  test('unsupported expressions -> null', () => {
    expect(parseCronExpression('')).toBeNull()
    expect(parseCronExpression('0 1 * *')).toBeNull()
    expect(parseCronExpression('0 1 1 * *')).toBeNull()
    expect(parseCronExpression('*/5 1 * * *')).toBeNull()
    expect(parseCronExpression('0 1 * * mon')).toBeNull()
  })
})

describe('getNextScheduledDate', () => {
  afterEach(() => vi.useRealTimers())

  test('next 01:00 after a fixed clock', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 0, 15, 12, 0, 0))
    expect(getNextScheduledDate('0 1 * * *')).toEqual(new Date(2026, 0, 16, 1, 0, 0))
  })
})
