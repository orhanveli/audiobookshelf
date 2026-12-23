import { afterEach, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { cronMatches, schedule, type CronTask } from '../../src/lib/cron'
import { validatePattern } from '../../src/lib/cron-validate'

type LegacyTimeMatcher = new (expression: string) => { match(date: Date): boolean }
const LegacyMatcher = require('../../../legacy/server/libs/nodeCron/time-matcher') as LegacyTimeMatcher
const legacyValidatePattern = require('../../../legacy/server/libs/nodeCron/pattern-validation') as (expression: string) => void

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const thrownMessage = (fn: () => void): string => {
  try {
    fn()
  } catch (err) {
    return (err as Error).message
  }
  throw new Error('did not throw')
}

describe('cronMatches', () => {
  // A Wednesday, 1 Jan, 29 Feb 2028 and a Sunday; every minute, at seconds 0 and 30.
  const days = [new Date(2026, 11, 16), new Date(2028, 0, 1), new Date(2028, 1, 29), new Date(2026, 11, 20)]
  const dates = days.flatMap((day) =>
    Array.from({ length: 24 * 60 }, (_, minute) => [0, 30].map((second) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, minute, second))).flat()
  )

  test.each(['30 0 * * *', '0 * * * *', '*/15 * * * *', '0 0 1 1 *', '0 12 * * mon-fri', '5,10 */2 * * sun'])('%s equals legacy TimeMatcher.match', (expression) => {
    const legacy = new LegacyMatcher(expression)
    const ours = dates.map((date) => cronMatches(expression, date))
    expect(ours).toEqual(dates.map((date) => legacy.match(date)))
    expect(ours.some(Boolean)).toBe(true)
  })

  // Upstream #5453: legacy keeps the values divisible by the step (`1-23/2` ran at even hours).
  test.each([
    ['0 1-23/2 * * *', '0 0 1,3,5,7,9,11,13,15,17,19,21,23 1-31 * *'],
    ['0 4-10/3 * * *', '0 0 4,7,10 * * *'],
    ['0 1,10-20/5 * * *', '0 0 1,10,15,20 * * *'],
    ['0 1-5/2,8 * * *', '0 0 1,3,5,8 * * *'],
    ['1-59/30 * * * *', '0 1,31 * * * *'],
    ['0 0 */2 * *', '0 0 0 1,3,5,7,9,11,13,15,17,19,21,23,25,27,29,31 * *'],
    ['0 0 1 */3 *', '0 0 0 1 1,4,7,10 *'],
    ['*/15 */6 * * *', '0 0,15,30,45 0,6,12,18 * * *'],
    ['10-20/30 * * * *', '0 10 * * * *'],
    ['0 0 * * 1-7/2', '0 0 0 * * 0,1,3,5'],
    ['0 0 * * 1-5/7', '0 0 0 * * 1'],
    ['0 0 * * */7', '0 0 0 * * 0'],
    // 7 is Sunday after the range is expanded; legacy reads `1-7` as `1-0` (Sunday and Monday) and `5-7` as `5-0` (Sunday to Friday)
    ['0 0 * * 1-7', '0 0 0 * * 0,1,2,3,4,5,6'],
    ['0 0 * * 5-7', '0 0 0 * * 0,5,6'],
    ['0 0 * * 0-7', '0 0 0 * * 0,1,2,3,4,5,6'],
    ['0 0 * * 7', '0 0 0 * * 0'],
    ['0 0 * * 07', '0 0 0 * * 0'],
    ['0 0 * * 3,7', '0 0 0 * * 0,3']
  ])('a step counts from the start of its range: %s', (expression, listed) => {
    const legacy = new LegacyMatcher(listed)
    expect(dates.map((date) => cronMatches(expression, date))).toEqual(dates.map((date) => legacy.match(date)))
  })
})

describe('validatePattern', () => {
  test.each(['61 * * * * *', '* 60 * * *', '* * * * * 8', 'x * * * *'])("%s throws legacy pattern-validation's message", (expression) => {
    expect(thrownMessage(() => validatePattern(expression))).toBe(thrownMessage(() => legacyValidatePattern(expression)))
  })

  test('accepts what legacy accepts', () => {
    for (const expression of ['30 0 * * *', '0 12 * * mon-fri', '*/5 * * * * *']) expect(() => validatePattern(expression)).not.toThrow()
  })
})

describe('schedule', () => {
  const tasks: CronTask[] = []
  const track = (task: CronTask) => (tasks.push(task), task)
  afterEach(() => {
    while (tasks.length) tasks.pop()!.stop()
  })

  test('throws for an invalid expression, with the validatePattern message', () => {
    expect(() => schedule('61 * * * * *', () => {})).toThrow('61 is a invalid expression for second')
  })

  test('runs fn on matching seconds: 2 or 3 runs in 2.5 s', async () => {
    const runs: number[] = []
    track(schedule('* * * * * *', () => runs.push(Math.floor(Date.now() / 1000))))
    await sleep(2500)
    expect(runs.length).toBeGreaterThanOrEqual(2)
    // No once-per-second assertion: a timer that fires early can run a second twice, as legacy (porting/watcher-cron.md).
    expect(runs.length).toBeLessThanOrEqual(3)
  })

  test('does not run on a second that does not match', async () => {
    let runs = 0
    const now = new Date()
    // A minute an hour away never matches inside this test.
    track(schedule(`${now.getSeconds()} ${now.getMinutes()} ${(now.getHours() + 1) % 24} * * *`, () => runs++))
    await sleep(1200)
    expect(runs).toBe(0)
  })

  test('stop prevents further runs; start resumes', async () => {
    let runs = 0
    const task = track(schedule('* * * * * *', () => runs++))
    await sleep(1200)
    task.stop()
    const stoppedAt = runs
    expect(stoppedAt).toBeGreaterThan(0)
    await sleep(1500)
    expect(runs).toBe(stoppedAt)
    task.start()
    await sleep(1500)
    expect(runs).toBeGreaterThan(stoppedAt)
  })

  test('a throwing fn and a rejecting fn are swallowed and the next second still runs', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => void unhandled.push(reason)
    process.on('unhandledRejection', onUnhandled)
    try {
      let throws = 0
      let rejects = 0
      track(
        schedule('* * * * * *', () => {
          throws++
          throw new Error('boom')
        })
      )
      track(
        schedule('* * * * * *', async () => {
          rejects++
          throw new Error('async boom')
        })
      )
      await sleep(2500)
      expect(throws).toBeGreaterThanOrEqual(2)
      expect(rejects).toBeGreaterThanOrEqual(2)
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  test('a stopped task leaves no timer: the process exits by itself', async () => {
    const cronPath = join(import.meta.dir, '../../src/lib/cron.ts')
    const script = `const { schedule } = await import(${JSON.stringify(cronPath)}); const task = schedule('* * * * * *', () => {}); setTimeout(() => task.stop(), 1200)`
    const proc = Bun.spawn([process.execPath, '-e', script], { stdout: 'ignore', stderr: 'pipe' })
    const timer = setTimeout(() => proc.kill(), 3000)
    const code = await proc.exited
    clearTimeout(timer)
    expect(proc.signalCode).toBeNull()
    expect(code).toBe(0)
  })
})
