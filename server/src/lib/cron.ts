// TypeScript port of `schedule` from legacy/server/libs/nodeCron (node-cron 3.x, ISC licence, Copyright (c) 2016 Lucas
// Merencia): `scheduled-task.js`, `scheduler.js`, `task.js` and `time-matcher.js`, with only what legacy's callers use:
// no options (every task starts at once), no time zone (process local time, container `TZ`), no missed-run recovery, no
// background tasks and no `storage` / `getTasks` registry (no caller).
import { convertExpression, validatePattern } from './cron-validate'

export interface CronTask {
  start(): void
  stop(): void
}

// Legacy `matchPattern`: a comma list or a single number, compared as strings.
const matchPattern = (pattern: string, value: number): boolean => (pattern.includes(',') ? pattern.split(',').includes(String(value)) : pattern === String(value))

/** Legacy `new TimeMatcher(expression)`: validates (throws legacy's message), then answers its `match`. */
function timeMatcher(expression: string): (date: Date) => boolean {
  validatePattern(expression)
  const [second, minute, hour, day, month, weekDay] = convertExpression(expression).split(' ') as [string, string, string, string, string, string]
  return (date) =>
    matchPattern(second, date.getSeconds()) &&
    matchPattern(minute, date.getMinutes()) &&
    matchPattern(hour, date.getHours()) &&
    matchPattern(day, date.getDate()) &&
    matchPattern(month, date.getMonth() + 1) &&
    matchPattern(weekDay, date.getDay())
}

/** Legacy `TimeMatcher.match` without time zone: six fields after `convertExpression`, comma lists, local `getSeconds/Minutes/Hours/Date/Month+1/Day`. */
export function cronMatches(expression: string, date: Date): boolean {
  return timeMatcher(expression)(date)
}

/** Legacy `cron.schedule(expression, func)`: validates (throws legacy's message), starts at once, checks every 1000 ms (timer from `setTimeout`, re-armed each check), runs `fn` when the current second matches and is later than the last run (no missed-run recovery). A throwing or rejecting `fn` is swallowed, as legacy's `Task` emits `task-failed` with no listener. */
export function schedule(expression: string, fn: () => unknown): CronTask {
  const match = timeMatcher(expression)
  let timeout: ReturnType<typeof setTimeout> | null = null

  // Legacy `Task.execute`.
  const execute = () => {
    try {
      const result = fn()
      if (result instanceof Promise) result.catch(() => {})
    } catch {
      // swallowed, as legacy's unheard `task-failed`
    }
  }

  const stop = () => {
    if (timeout) clearTimeout(timeout)
    timeout = null
  }

  // Legacy `Scheduler.start`; with recovery off only the current second (`i === 0`) of its missed-run loop can run.
  const start = () => {
    stop()
    let lastExecution = new Date()
    const matchTime = () => {
      const date = new Date()
      if (lastExecution.getTime() < date.getTime() && match(date)) {
        execute()
        date.setMilliseconds(0)
        lastExecution = date
      }
      timeout = setTimeout(matchTime, 1000)
    }
    matchTime()
  }

  start()
  return { start, stop }
}
