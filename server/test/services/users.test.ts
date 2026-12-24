import { expect, test } from 'bun:test'
import { makeApp, useTempDir } from '../auth/helpers'

useTempDir()

test('touchLastSeen sets lastSeen and updatedAt to the given time as Sequelize strings, nothing else', async () => {
  const { deps } = await makeApp()
  const row = () => deps.sqlite.query("SELECT * FROM users WHERE username = 'user'").get() as Record<string, unknown>
  const before = row()
  const others = deps.sqlite.query("SELECT * FROM users WHERE username != 'user' ORDER BY id").all()
  await deps.users.touchLastSeen(before.id as string, new Date(Date.UTC(2026, 11, 16, 14, 5, 6, 789)))
  expect(row()).toEqual({ ...before, lastSeen: '2026-12-16 14:05:06.789 +00:00', updatedAt: '2026-12-16 14:05:06.789 +00:00' })
  expect(deps.sqlite.query("SELECT * FROM users WHERE username != 'user' ORDER BY id").all()).toEqual(others)
})
