import { afterAll, beforeAll, describe, expect, setSystemTime, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { playbackSessions } from '../../src/db/schema'
import { fixtureIdentity, makeApp, useTempDir } from '../auth/helpers'
import { asJson } from '../helpers/fixture-items'

// Legacy computes `today` and the local-session dates with `date-and-time` / `Date` in the server's local time zone; the capture ran in UTC.
const previousTz = process.env.TZ
// `bun test` runs in UTC with TZ unset, and deleting TZ switches to the machine zone: restore the zone in effect, not the variable.
const previousZone = Intl.DateTimeFormat().resolvedOptions().timeZone
const previousHours = new Date(0).getHours()
const captured = JSON.parse(readFileSync(join(import.meta.dir, 'listening-stats-user.json'), 'utf8')) as { capturedOn: string; stats: Record<string, unknown> }

beforeAll(() => {
  process.env.TZ = 'UTC'
  // `today` counts the sessions dated on the capture day.
  setSystemTime(new Date(`${captured.capturedOn}T12:00:00.000Z`))
})
afterAll(() => {
  setSystemTime()
  // Assigning `undefined` would set the string "undefined".
  process.env.TZ = previousTz ?? previousZone
  if (new Date(0).getHours() !== previousHours) throw new Error('listening.test.ts: time zone not restored')
})

useTempDir()

const { userId } = fixtureIdentity()

describe('getUserListeningStats (legacy ApiRouter.getUserListeningStatsHelpers)', () => {
  test("equals legacy's GET /api/me/listening-stats for the fixture user's sessions", async () => {
    const { deps } = await makeApp()
    const stats = await deps.areas.usersAuth.getUserListeningStats(userId)
    expect(asJson(stats)).toEqual(captured.stats)
    expect(Object.keys(stats as object)).toEqual(Object.keys(captured.stats))
  })

  test('totals and the day / weekday buckets', async () => {
    const { deps } = await makeApp()
    const stats = (await deps.areas.usersAuth.getUserListeningStats(userId)) as Record<string, any>
    expect(stats.totalTime).toBe(14)
    expect(stats.today).toBe(10)
    expect(stats.days).toEqual({ '2026-01-01': 4, '2026-12-08': 10 })
    expect(stats.dayOfWeek).toEqual({ Thursday: 4, Tuesday: 10 })
    expect(stats.recentSessions.map((s: { displayTitle: string }) => s.displayTitle)).toEqual(['Episode One', 'Book Solo', 'Book 1'])
  })

  test('a session without listening time adds 0 to its weekday, no day, and a null item time (legacy null arithmetic)', async () => {
    const { deps } = await makeApp()
    // `Book 1`'s only session: 2026-01-01, a Thursday, 4 s. Saved as 0, the session object holds null (`timeListening || null`).
    const [book1] = await deps.db.select().from(playbackSessions).where(eq(playbackSessions.displayTitle, 'Book 1'))
    await deps.db.update(playbackSessions).set({ timeListening: 0 }).where(eq(playbackSessions.id, book1!.id))
    const stats = (await deps.areas.usersAuth.getUserListeningStats(userId)) as Record<string, any>
    expect(stats.items[book1!.extraData!.libraryItemId as string].timeListening).toBeNull()
    expect(stats.dayOfWeek).toEqual({ Thursday: 0, Tuesday: 10 })
    expect(stats.days).toEqual({ '2026-12-08': 10 })
    expect(stats.totalTime).toBe(10)
  })

  test('getUserListeningSessions: newest update first', async () => {
    const { deps } = await makeApp()
    const sessions = await deps.areas.usersAuth.getUserListeningSessions(userId)
    expect(sessions.map((s) => s.updatedAt)).toEqual([...sessions.map((s) => s.updatedAt)].sort((a, b) => b - a))
    expect(sessions).toHaveLength(3)
  })
})
