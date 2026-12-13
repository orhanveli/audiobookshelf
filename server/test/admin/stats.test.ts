import { describe, expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { yearStart } from '../../src/services/queries/admin-stats'
import { BASE, login, logs, makeApp, useTempDir } from '../auth/helpers'

useTempDir()

const itemIdOf = (deps: Awaited<ReturnType<typeof makeApp>>['deps'], title: string) => deps.sqlite.query<{ id: string }, [string]>('SELECT li.id FROM libraryItems li JOIN books b ON b.id = li.mediaId WHERE b.title = ?').get(title)!.id

describe('StatsService', () => {
  // Legacy's answer for the fixture (contract case `stats: year 2026 as admin` compares it live): three books, authors and
  // sessions added on 2026-12-08; Book Solo is the only book with a cover file.
  test('getStatsForYear(2026) on the fixture equals legacy', async () => {
    const { deps } = await makeApp()
    const cover = join(deps.config.metadataPath, 'cover.jpg')
    writeFileSync(cover, 'x')
    deps.sqlite.run("UPDATE books SET coverPath = ? WHERE title = 'Book Solo'", [cover])
    expect(await deps.areas.admin.stats.getStatsForYear(2026)).toEqual({
      numListeningSessions: 3,
      numBooksAdded: 3,
      numAuthorsAdded: 3,
      totalBooksAddedSize: 35242,
      totalBooksAddedDuration: 10,
      booksAddedWithCovers: [itemIdOf(deps, 'Book Solo')],
      totalBooksSize: 35242,
      totalBooksDuration: 10.112654,
      totalListeningTime: 14,
      numBooks: 3,
      topAuthors: [
        { name: 'Author Two', time: 6 },
        { name: 'Author One', time: 4 }
      ],
      topNarrators: [
        { name: 'Narrator One', time: 6 },
        { name: 'Narrator Two', time: 4 }
      ],
      topGenres: [
        { genre: 'Fiction', time: 10 },
        { genre: 'Mystery', time: 6 }
      ]
    })
  })

  test('a year with nothing added still counts every book in the totals (legacy\'s ":nextYear" is never replaced)', async () => {
    const { deps } = await makeApp()
    expect(await deps.areas.admin.stats.getStatsForYear(2025)).toMatchObject({ numBooksAdded: 0, numListeningSessions: 0, totalBooksSize: 35242, numBooks: 3, topAuthors: [] })
  })

  test('getServerStats on the fixture', async () => {
    const { deps } = await makeApp()
    expect(deps.areas.admin.stats.getServerStats()).toEqual({
      books: { totalSize: 35242, numItems: 3, numAudioFiles: 3 },
      podcasts: { totalSize: 12940, numItems: 1, numAudioFiles: 2 },
      total: { totalSize: 48182, numItems: 4, numAudioFiles: 5 }
    })
  })

  test('year bounds are local midnight written in UTC, as Sequelize writes the string for a DATE column', () => {
    const local = new Date(2026, 0, 1)
    expect(yearStart(2026)).toBe(`${local.toISOString().slice(0, 10)} ${local.toISOString().slice(11, 23)} +00:00`)
    expect(yearStart(2026.5)).toBe('Invalid date')
  })

  test('legacy throws answered with 500: a session genre that is not a string', async () => {
    const { app, deps } = await makeApp()
    deps.sqlite.run(`UPDATE playbackSessions SET mediaMetadata = json_set(mediaMetadata, '$.genres', json('[5]')) WHERE timeListening = 6`)
    const { user } = (await (await login(app, 'admin')).json()) as { user: { accessToken: string } }
    const res = await app.request(`${BASE}/api/stats/year/2026`, { headers: { authorization: `Bearer ${user.accessToken}` } })
    expect(res.status).toBe(500)
    // Answered by the handler, not by a throw reaching app.onError.
    expect(logs.error.mock.calls.flat().join(' ')).not.toContain('Unhandled error')
    // The failure is still logged, at error level (legacy writes a fatal line before its process exits).
    expect(logs.error.mock.calls.some((args) => args[1] === '[adminStats] getStatsForYear 2026: listening session tally failed' && args[2] instanceof TypeError)).toBe(true)
  })
})
