import { afterEach, expect, spyOn, test } from 'bun:test'
import { LongTimeout } from '../../src/lib/long-timeout'

const MAX = 2 ** 31 - 1
type Pending = { fn: () => void; ms: number }

let spies: Array<{ mockRestore(): void }> = []
afterEach(() => {
  for (const spy of spies) spy.mockRestore()
  spies = []
})

/** Replaces `setTimeout`/`clearTimeout` so a test steps through the chain by hand (a 3·2^31 ms wait cannot be faked by a clock here). */
function stubTimers() {
  const pending: Pending[] = []
  const cleared: unknown[] = []
  const handle = { unref: () => handle }
  spies.push(
    spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms: number) => {
      pending.push({ fn, ms })
      return handle
    }) as never),
    spyOn(globalThis, 'clearTimeout').mockImplementation(((timer: unknown) => void cleared.push(timer)) as never)
  )
  return { pending, cleared, handle }
}

test('a timeout past 2^31-1 ms is chained and the callback runs once, after the full delay (legacy utils/longTimeout.js)', () => {
  const { pending } = stubTimers()
  let calls = 0
  new LongTimeout(3 * 2 ** 31, () => calls++)
  const delays: number[] = []
  while (pending.length) {
    const next = pending.shift()!
    delays.push(next.ms)
    expect(calls).toBe(0)
    next.fn()
  }
  expect(delays.every((ms) => ms <= MAX)).toBe(true)
  expect(delays.slice(0, 2)).toEqual([MAX, MAX])
  expect(delays.reduce((a, b) => a + b, 0)).toBe(3 * 2 ** 31)
  expect(calls).toBe(1)
})

test('a short timeout is one setTimeout', () => {
  const { pending } = stubTimers()
  let calls = 0
  new LongTimeout(50, () => calls++)
  expect(pending.map((p) => p.ms)).toEqual([50])
  pending[0]!.fn()
  expect(calls).toBe(1)
})

test('clear() clears the live timer and stops the chain', () => {
  const { pending, cleared, handle } = stubTimers()
  let calls = 0
  const timeout = new LongTimeout(3 * 2 ** 31, () => calls++)
  pending.shift()!.fn() // second link is now scheduled
  timeout.clear()
  expect(cleared).toEqual([handle])
  // A link that was already firing must not reschedule or call back.
  const queued = pending.length
  pending.shift()?.fn()
  expect(pending.length).toBeLessThanOrEqual(queued - 1)
  expect(calls).toBe(0)
})

test('the timer does not keep the process alive (unref)', async () => {
  let unrefs = 0
  spies.push(spyOn(globalThis, 'setTimeout').mockImplementation((() => ({ unref: () => void unrefs++ })) as never))
  new LongTimeout(1000, () => {})
  expect(unrefs).toBe(1)
})
