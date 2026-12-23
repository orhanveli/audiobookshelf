import { afterAll, beforeAll, expect, test } from 'bun:test'
import { backupFromDetails, detailsString, newBackup } from '../../src/backups-notify/backup'
import { SERVER_VERSION } from '../../src/version'

const previousTz = process.env.TZ
beforeAll(() => {
  process.env.TZ = 'UTC'
})
afterAll(() => {
  if (previousTz === undefined) delete process.env.TZ
  else process.env.TZ = previousTz
})

test('construct from details', () => {
  const backup = backupFromDetails(['2026-01-02T0304', '1', '1767323040000', '2.38.0'], '/data/b/2026-01-02T0304.audiobookshelf', 7)
  // Legacy `toJSON` key order.
  expect(JSON.stringify(backup)).toBe(
    JSON.stringify({
      id: '2026-01-02T0304',
      key: null, // v2.2.23 and below stored '1'
      backupDirPath: '/data/b',
      datePretty: 'Fri, Jan 2 2026 03:04',
      fullPath: '/data/b/2026-01-02T0304.audiobookshelf',
      path: 'backups/2026-01-02T0304.audiobookshelf',
      filename: '2026-01-02T0304.audiobookshelf',
      fileSize: null,
      createdAt: 1767323040000,
      serverVersion: '2.38.0'
    })
  )
  expect(backupFromDetails(['x', 'sqlite', '5'], '/b/x.audiobookshelf', 7)).toMatchObject({ key: 'sqlite', serverVersion: null })
})

test('setData uses local time', () => {
  const now = new Date('2026-01-02T03:04:05Z')
  expect(newBackup('/data/b', now)).toEqual({
    id: '2026-01-02T0304',
    key: 'sqlite',
    backupDirPath: '/data/b',
    datePretty: 'Fri, Jan 2 2026 03:04',
    fullPath: '/data/b/2026-01-02T0304.audiobookshelf',
    path: 'backups/2026-01-02T0304.audiobookshelf',
    filename: '2026-01-02T0304.audiobookshelf',
    fileSize: null,
    createdAt: now.getTime(),
    serverVersion: SERVER_VERSION
  })
  // The setting as stored (BACKUP_PATH may end in a slash), as legacy.
  expect(newBackup('/data/b/', now)).toMatchObject({ backupDirPath: '/data/b/', fullPath: '/data/b/2026-01-02T0304.audiobookshelf' })
  process.env.TZ = 'Asia/Tokyo'
  try {
    expect(newBackup('/data/b', now)).toMatchObject({ id: '2026-01-02T1204', datePretty: 'Fri, Jan 2 2026 12:04' })
  } finally {
    process.env.TZ = 'UTC'
  }
})

test('detailsString round-trips through backupFromDetails', () => {
  const backup = newBackup('/data/b', new Date('2026-11-23T14:05:00Z'))
  expect(detailsString(backup)).toBe(`2026-11-23T1405\nsqlite\n${backup.createdAt}\n${SERVER_VERSION}`)
  expect(backupFromDetails(detailsString(backup).split('\n'), backup.fullPath, 7)).toEqual(backup)
})

test.each(['soon', '', ' ', 'NaN', 'Infinity', '1e300', undefined])('createdAt %p is no date: the file time counts', (text) => {
  const details = ['x', 'sqlite', text, '2.38.0'] as string[]
  expect(backupFromDetails(details, '/b/x.audiobookshelf', 1767323040000.7)).toMatchObject({ createdAt: 1767323040000, datePretty: 'Fri, Jan 2 2026 03:04' })
})
