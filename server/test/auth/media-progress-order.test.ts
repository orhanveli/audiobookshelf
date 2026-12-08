import { describe, expect, test } from 'bun:test'
import { login, makeApp, useTempDir } from './helpers'

useTempDir()

// Legacy loads the user with `include: mediaProgress` (a LEFT JOIN). SQLite plans it through
// media_progresses_user_item_finished_time (userId, mediaItemId, isFinished, currentTime), so the rows come back ordered by
// mediaItemId, not by rowid. Checked against legacy's Sequelize 3.44.2 on a copy of the fixture DB (see porting/users-auth.md, M2).
describe('login payload: user.mediaProgress order', () => {
  test('follows the index order (mediaItemId), not insertion order', async () => {
    const { app, deps } = await makeApp()
    const userId = deps.sqlite.query<{ id: string }, []>("SELECT id FROM users WHERE username = 'user'").get()!.id
    // Inserted last (highest rowid) but with the smallest mediaItemId, so the two orders differ.
    deps.sqlite.run(
      "INSERT INTO mediaProgresses (id, userId, mediaItemId, mediaItemType, duration, currentTime, isFinished, hideFromContinueListening, createdAt, updatedAt) VALUES ('zzz-last-inserted', ?, '00000000-aaaa-bbbb-cccc-000000000000', 'book', 10, 1, 0, 0, '2026-12-07 00:00:00.000 +00:00', '2026-12-07 00:00:00.000 +00:00')",
      [userId]
    )
    const inDb = (order: string) => deps.sqlite.query<{ mediaItemId: string }, [string]>(`SELECT mediaItemId FROM mediaProgresses WHERE userId = ? ORDER BY ${order}`).all(userId).map((r) => r.mediaItemId)
    // The two orders must differ, or this test proves nothing.
    expect(inDb('rowid')).not.toEqual(inDb('mediaItemId'))

    const body = (await (await login(app, 'user')).json()) as { user: { mediaProgress: { mediaItemId: string }[] } }
    expect(body.user.mediaProgress.map((p) => p.mediaItemId)).toEqual(inDb('mediaItemId'))
    expect(body.user.mediaProgress).toHaveLength(inDb('rowid').length)
  })
})
