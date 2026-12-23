import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../src/types'

// Ids come from the committed fixture so a rebuilt fixture keeps the cases valid.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const itemOf = (title: string) =>
  db.query<{ id: string }, [string, string]>('SELECT li.id FROM libraryItems li LEFT JOIN books b ON b.id = li.mediaId LEFT JOIN podcasts p ON p.id = li.mediaId WHERE b.title = ? OR p.title = ?').get(title, title)!.id
const userIdOf = (username: string) => db.query<{ id: string }, [string]>('SELECT id FROM users WHERE username = ?').get(username)!.id
const bookSolo = itemOf('Book Solo') // explicit; `user`'s bookmarks (times 1 and 2) and finished progress
const book1 = itemOf('Book 1') // tag `adult`; `user`'s progress, already hidden from continue listening
const ebookOnly = itemOf('Ebook Only') // no progress
const podcast = itemOf('Fixture Podcast')
const episodeId = (title: string) => db.query<{ id: string }, [string]>('SELECT id FROM podcastEpisodes WHERE title = ?').get(title)!.id
const episodeOne = episodeId('Episode One') // `user`'s finished progress
const episodeTwo = episodeId('Episode Two')
const progressOf = (title: string) =>
  db.query<{ id: string }, [string, string]>('SELECT mp.id FROM mediaProgresses mp LEFT JOIN books b ON b.id = mp.mediaItemId LEFT JOIN podcastEpisodes e ON e.id = mp.mediaItemId WHERE b.title = ? OR e.title = ?').get(title, title)!.id
const book1Progress = progressOf('Book 1')
const bookSoloProgress = progressOf('Book Solo')
const seriesA = db.query<{ id: string }, [string]>('SELECT id FROM series WHERE name = ?').get('Series A')!.id
const sessionOf = (username: string) => db.query<{ id: string }, [string]>('SELECT s.id FROM sessions s JOIN users u ON u.id = s.userId WHERE u.username = ?').get(username)!.id
const userSession = sessionOf('user') // the fixture's own session of `user`
const rootSession = sessionOf('root')
const rootId = userIdOf('root')
const userId = userIdOf('user')
db.close()

const unknown = '00000000-0000-4000-8000-000000000000'

// Row indexes in rowid order (dbTables): the fixture's three progress rows are 0-2 (Book 1, Book Solo, Episode One); `user` is users row 2.
// dbTables compare the whole table after each case of a pair, so a group allows every value its cases write at request time.
const progressAllow = [
  '/mediaProgresses/0/updatedAt', // request time on each server
  '/mediaProgresses/0/finishedAt', // Date.now() on each server
  '/mediaProgresses/1/updatedAt', // request time (batch)
  '/mediaProgresses/2/updatedAt', // request time
  '/mediaProgresses/2/finishedAt', // Date.now(): Episode One is re-finished (under 10 s left) on each server
  '/mediaProgresses/3/id', // new row: random uuid
  '/mediaProgresses/3/createdAt', // new row: creation time
  '/mediaProgresses/3/updatedAt', // request time
  '/mediaProgresses/3/finishedAt', // Date.now() on each server
  '/mediaProgresses/4/id', // new row: random uuid
  '/mediaProgresses/4/createdAt', // P2-R20: legacy takes createdAt from the body, here it is the creation time (porting/users-auth.md)
  '/mediaProgresses/4/updatedAt', // request time
  '/mediaProgresses/4/finishedAt' // Date.now() on each server
]
const userUpdated = '/users/2/updatedAt' // written at request time on each server
// sessions table: rows 0-2 are the fixture's, then one per actor the pair logs in. Deletes shift the indexes, so every row may hold
// a login's random id and token and its login, rotation and expiry times. userId, userAgent, ipAddress and lastRefreshToken* stay compared.
const sessionRows = Array.from({ length: 9 }, (_, i) => ['id', 'refreshToken', 'expiresAt', 'createdAt', 'updatedAt'].map((col) => `/sessions/${i}/${col}`)).flat()

const continueListening: Partial<ContractCase> = {
  mutates: true,
  pairGroup: 'me: continue listening',
  dbTables: ['mediaProgresses'],
  allow: ['/mediaProgresses/1/updatedAt', '/mediaProgress/1/lastUpdate' /* Book Solo's row, written at request time */]
}
const progress: Partial<ContractCase> = { mutates: true, pairGroup: 'me: progress writes', dbTables: ['mediaProgresses'], allow: progressAllow }
const progressCase = (name: string, method: ContractCase['method'], p: string, body: unknown, as: ContractCase['as'] = 'user'): ContractCase => ({ name: `me: ${name}`, method, path: p, as, body, ...progress })

export const cases: ContractCase[] = [
  // Progress writes, composed in one pair: each case sees the rows the earlier ones left.
  // A body that moves the position also sends `progress`, and un-finishing sends no `currentTime`: without that this server differs
  // on purpose (upstream #5468, #5844; rows in server/porting/playback.md), pinned in server/test/services/media-progress.test.ts.
  progressCase('update book progress', 'PATCH', `/api/me/progress/${book1}`, { currentTime: 10, duration: 100, progress: 0.1 }),
  progressCase('create book progress', 'PATCH', `/api/me/progress/${ebookOnly}`, { currentTime: 5, duration: 20, progress: 0.25, ebookLocation: 'epubcfi(/6/2)', ebookProgress: 0.25 }),
  progressCase('finish book progress', 'PATCH', `/api/me/progress/${ebookOnly}`, { isFinished: true }),
  progressCase('mark finished from time remaining', 'PATCH', `/api/me/progress/${book1}`, { currentTime: 95 }),
  progressCase('un-finish book progress resets time', 'PATCH', `/api/me/progress/${book1}`, { isFinished: false }),
  progressCase('mark finished from percent complete', 'PATCH', `/api/me/progress/${book1}`, { currentTime: 92, markAsFinishedPercentComplete: 90 }),
  progressCase('progress with string values', 'PATCH', `/api/me/progress/${book1}`, { currentTime: '20', progress: '0.2', hideFromContinueListening: 'true' }),
  progressCase('finish with a string boolean', 'PATCH', `/api/me/progress/${book1}`, { isFinished: 'true' }),
  progressCase('un-finish with a string boolean', 'PATCH', `/api/me/progress/${book1}`, { isFinished: 'false' }),
  progressCase('create episode progress with createdAt', 'PATCH', `/api/me/progress/${podcast}/${episodeTwo}`, { currentTime: 3, duration: 60, progress: 0.05, createdAt: 1700000000000 }),
  progressCase('un-finish episode progress', 'PATCH', `/api/me/progress/${podcast}/${episodeOne}`, { isFinished: false }),
  progressCase('progress with a lastUpdate', 'PATCH', `/api/me/progress/${podcast}/${episodeOne}`, { currentTime: 1, progress: 0.1, lastUpdate: 1700000000000 }),
  progressCase('finish episode progress', 'PATCH', `/api/me/progress/${podcast}/${episodeTwo}`, { isFinished: true, finishedAt: 1700000000000 }),
  progressCase('progress for a podcast item without episode (400)', 'PATCH', `/api/me/progress/${podcast}`, { currentTime: 1 }),
  progressCase('progress for an unknown item (404)', 'PATCH', `/api/me/progress/${unknown}`, { currentTime: 1 }),
  progressCase('progress for an unknown episode (404)', 'PATCH', `/api/me/progress/${podcast}/${unknown}`, { currentTime: 1 }),
  progressCase('progress for an episode of another item (400)', 'PATCH', `/api/me/progress/${book1}/${episodeOne}`, { currentTime: 1 }),
  progressCase('progress for a hidden item as tagged (403)', 'PATCH', `/api/me/progress/${book1}`, { currentTime: 1 }, 'tagged'),
  progressCase('progress for an episode in another library as restricted (403)', 'PATCH', `/api/me/progress/${podcast}/${episodeOne}`, { currentTime: 1 }, 'restricted'),
  // The body's id/userId/mediaItemId/... are ignored (P2-R20): that case is in pending/me-progress-allowlist.ts, unit-pinned.
  // Unusual payloads: a custom time-remaining threshold, an invalid lastUpdate (warned, ignored), a string boolean that is neither 'true' nor 'false'.
  // Book 1 (duration 100) is not finished here: at 92, 8 s left stays unfinished with a threshold of 6, would finish with the default 10.
  progressCase('mark finished from a custom time remaining', 'PATCH', `/api/me/progress/${book1}`, { currentTime: 92, progress: 0.92, markAsFinishedTimeRemaining: 6 }),
  progressCase('progress with an invalid lastUpdate', 'PATCH', `/api/me/progress/${ebookOnly}`, { currentTime: 4, progress: 0.2, lastUpdate: 'not-a-date' }),
  progressCase('progress with a non-boolean string', 'PATCH', `/api/me/progress/${ebookOnly}`, { currentTime: 3, progress: 0.15, hideFromContinueListening: 'yes' }),

  // Own pair: an invalid finishedAt on finishing a row.
  { name: 'me: finish with an invalid finishedAt', method: 'PATCH', path: `/api/me/progress/${book1}`, as: 'user', body: { isFinished: true, finishedAt: 'garbage' }, mutates: true, dbTables: ['mediaProgresses'], allow: ['/mediaProgresses/0/updatedAt' /* request time */] },

  progressCase('batch update with two entries', 'PATCH', '/api/me/progress/batch/update', [{ libraryItemId: bookSolo, currentTime: 2 }, { libraryItemId: podcast, episodeId: episodeTwo, currentTime: 4, progress: 0.07 }]),
  progressCase('batch update where every entry fails', 'PATCH', '/api/me/progress/batch/update', [{ libraryItemId: unknown }, { episodeId: unknown }]),
  progressCase('batch update with an empty array (400)', 'PATCH', '/api/me/progress/batch/update', []),
  progressCase('batch update with an object (400)', 'PATCH', '/api/me/progress/batch/update', { libraryItemId: bookSolo }),

  // Continue listening and delete, in their own pair (fresh fixture rows). Book Solo's row (1) is hidden at request time.
  ...[
    { name: 'hide item from continue listening', path: `/api/me/progress/${bookSoloProgress}/remove-from-continue-listening` },
    { name: 'hide item already hidden', path: `/api/me/progress/${book1Progress}/remove-from-continue-listening` },
    { name: 'hide unknown progress (404)', path: `/api/me/progress/${unknown}/remove-from-continue-listening` },
    { name: "hide another user's progress as admin (404)", path: `/api/me/progress/${bookSoloProgress}/remove-from-continue-listening`, as: 'admin' as const }
  ].map((c): ContractCase => ({ name: `me: ${c.name}`, method: 'GET', path: c.path, as: c.as ?? 'user', ...continueListening })),
  { name: "me: delete another user's progress as admin (404)", method: 'DELETE', path: `/api/me/progress/${bookSoloProgress}`, as: 'admin', ...continueListening },
  { name: 'me: delete own progress', method: 'DELETE', path: `/api/me/progress/${bookSoloProgress}`, as: 'user', ...continueListening },
  { name: 'me: delete progress again (404)', method: 'DELETE', path: `/api/me/progress/${bookSoloProgress}`, as: 'user', ...continueListening },

  // Series continue listening (users.extraData).
  ...[
    { name: 'hide series from continue listening', path: `/api/me/series/${seriesA}/remove-from-continue-listening`, allow: [userUpdated] },
    { name: 'hide series again (no change)', path: `/api/me/series/${seriesA}/remove-from-continue-listening`, allow: [userUpdated] },
    { name: 'readd series to continue listening', path: `/api/me/series/${seriesA}/readd-to-continue-listening`, allow: [userUpdated] },
    { name: 'readd series not hidden (no change)', path: `/api/me/series/${seriesA}/readd-to-continue-listening`, allow: [userUpdated] },
    { name: 'hide unknown series (404)', path: `/api/me/series/${unknown}/remove-from-continue-listening`, allow: [userUpdated] },
    { name: 'readd unknown series (404)', path: `/api/me/series/${unknown}/readd-to-continue-listening`, allow: [userUpdated] }
  ].map((c): ContractCase => ({ name: `me: ${c.name}`, method: 'GET', path: c.path, as: 'user', allow: c.allow, mutates: true, pairGroup: 'me: series continue listening', dbTables: ['users'] })),

  // Bookmarks (users.bookmarks). A new bookmark's createdAt is Date.now(), so the column is allowed once one exists.
  ...[
    { name: 'create bookmark at an existing time renames it', method: 'POST' as const, path: `/api/me/item/${bookSolo}/bookmark`, body: { time: 1, title: 'Renamed' }, allow: [userUpdated] },
    { name: 'create bookmark at the same time and title (no change)', method: 'POST' as const, path: `/api/me/item/${bookSolo}/bookmark`, body: { time: 1, title: 'Renamed' }, allow: [userUpdated] },
    { name: 'update bookmark', method: 'PATCH' as const, path: `/api/me/item/${bookSolo}/bookmark`, body: { time: 2, title: 'Updated' }, allow: [userUpdated] },
    { name: 'update bookmark time not found (404)', method: 'PATCH' as const, path: `/api/me/item/${bookSolo}/bookmark`, body: { time: 99, title: 'Nope' }, allow: [userUpdated] },
    { name: 'update bookmark without title (400)', method: 'PATCH' as const, path: `/api/me/item/${bookSolo}/bookmark`, body: { time: 2 }, allow: [userUpdated] },
    { name: 'create bookmark with invalid time (400)', method: 'POST' as const, path: `/api/me/item/${bookSolo}/bookmark`, body: { time: 'abc', title: 'x' }, allow: [userUpdated] },
    { name: 'create bookmark with null time (400)', method: 'POST' as const, path: `/api/me/item/${bookSolo}/bookmark`, body: { time: null, title: 'x' }, allow: [userUpdated] },
    { name: 'create bookmark with non-string title (400)', method: 'POST' as const, path: `/api/me/item/${bookSolo}/bookmark`, body: { time: 3, title: 4 }, allow: [userUpdated] },
    { name: 'create bookmark on unknown item (404)', method: 'POST' as const, path: `/api/me/item/${unknown}/bookmark`, body: { time: 3, title: 'x' }, allow: [userUpdated] },
    { name: 'create bookmark on hidden item as tagged (403)', method: 'POST' as const, path: `/api/me/item/${book1}/bookmark`, body: { time: 3, title: 'x' }, as: 'tagged' as const, allow: [userUpdated] },
    { name: 'update bookmark on hidden item as tagged (403)', method: 'PATCH' as const, path: `/api/me/item/${book1}/bookmark`, body: { time: 3, title: 'x' }, as: 'tagged' as const, allow: [userUpdated] },
    { name: 'delete bookmark on hidden item as tagged (403)', method: 'DELETE' as const, path: `/api/me/item/${book1}/bookmark/3`, as: 'tagged' as const, allow: [userUpdated] },
    { name: 'delete bookmark time not found (404)', method: 'DELETE' as const, path: `/api/me/item/${bookSolo}/bookmark/99`, allow: [userUpdated] },
    { name: 'delete bookmark with invalid time (400)', method: 'DELETE' as const, path: `/api/me/item/${bookSolo}/bookmark/abc`, allow: [userUpdated] },
    { name: 'delete bookmark', method: 'DELETE' as const, path: `/api/me/item/${bookSolo}/bookmark/1`, allow: [userUpdated] },
    { name: 'delete bookmark on unknown item (404)', method: 'DELETE' as const, path: `/api/me/item/${unknown}/bookmark/1`, allow: [userUpdated] },
    {
      name: 'create bookmark',
      method: 'POST' as const,
      path: `/api/me/item/${bookSolo}/bookmark`,
      body: { time: 42.5, title: 'New' },
      allow: [userUpdated, '/createdAt' /* Date.now() on each server */, '/users/2/bookmarks' /* holds that createdAt */]
    }
  ].map((c): ContractCase => ({ name: `me: ${c.name}`, method: c.method, path: c.path, as: c.as ?? 'user', body: c.body, allow: c.allow, mutates: true, pairGroup: 'me: bookmarks', dbTables: ['users'] })),

  // Password change. The new hash is salted per server.
  ...[
    { name: 'change password as guest (403)', as: 'guest' as const, body: { password: 'contract-guest-pw', newPassword: 'x' } },
    { name: 'change password without fields (400)', as: 'user' as const, body: {} },
    { name: 'change password with a non-string new password (400)', as: 'user' as const, body: { password: 'contract-user-pw', newPassword: 5 } },
    { name: 'change password with the wrong current password (400)', as: 'user' as const, body: { password: 'wrong', newPassword: 'next-pw' } },
    { name: 'change password to empty as user (400)', as: 'user' as const, body: { password: 'contract-user-pw', newPassword: '' } },
    {
      name: 'change password with x-refresh-token keeps the current session',
      as: 'user' as const,
      body: { password: 'contract-user-pw', newPassword: 'contract-user-pw-2' },
      headers: { 'x-refresh-token': '{{refreshToken}}' },
      allow: ['/user/accessToken', '/user/refreshToken' /* new random tokens per server */, '/users/2/pash' /* bcrypt salt */, userUpdated]
    },
    { name: 'change password without a refresh token drops every session', as: 'admin' as const, body: { password: 'contract-admin-pw', newPassword: 'contract-admin-pw-2' }, allow: ['/users/1/pash' /* bcrypt salt */, '/users/1/updatedAt' /* request time */, '/users/2/pash', userUpdated] }
  ].map((c): ContractCase => ({ name: `me: ${c.name}`, method: 'PATCH', path: '/api/me/password', as: c.as, body: c.body, headers: c.headers, allow: [...(c.allow ?? ['/users/2/pash', userUpdated]), ...sessionRows], mutates: true, pairGroup: 'me: password', dbTables: ['users', 'sessions'] })),
  // Read back in the same pair: `user` kept only the rotated session (now current), `admin` has none left.
  { name: 'me: sessions after password change as user', method: 'GET', path: '/api/me/sessions', as: 'user', headers: { 'x-refresh-token': '{{refreshToken}}' }, allow: ['/sessions/0/id', '/sessions/0/createdAt', '/sessions/0/updatedAt'], mutates: true, pairGroup: 'me: password' },
  { name: 'me: sessions after password change as admin', method: 'GET', path: '/api/me/sessions', as: 'admin', mutates: true, pairGroup: 'me: password' },
  {
    name: 'me: change password limiter after 40 failures (429)',
    method: 'PATCH',
    path: '/api/me/password',
    as: 'user',
    body: { password: 'wrong', newPassword: 'next-pw' },
    repeat: 41,
    mutates: true
  },

  // Auth sessions.
  ...[
    { name: 'delete session as guest (403)', as: 'guest' as const, id: userSession },
    { name: 'delete session with a non-UUID id (400)', as: 'user' as const, id: 'not-a-uuid' },
    { name: "delete another user's session (404)", as: 'user' as const, id: rootSession },
    { name: 'delete own session', as: 'user' as const, id: userSession },
    { name: 'delete own session again (404)', as: 'user' as const, id: userSession }
  ].map((c): ContractCase => ({ name: `me: ${c.name}`, method: 'DELETE', path: `/api/me/sessions/${c.id}`, as: c.as, mutates: true, pairGroup: 'me: auth sessions', dbTables: ['sessions'], allow: sessionRows })),
  { name: 'me: sessions after deleting one as user', method: 'GET', path: '/api/me/sessions', as: 'user', allow: ['/sessions/0/id', '/sessions/0/createdAt', '/sessions/0/updatedAt'], mutates: true, pairGroup: 'me: auth sessions' },

  // E-reader devices (email-settings is settings row 2).
  ...[
    { name: 'ereader devices without createEreader (403)', as: 'user' as const, body: { ereaderDevices: [] } },
    { name: 'ereader devices without an array (400)', as: 'root' as const, body: { ereaderDevices: 'x' } },
    { name: 'ereader devices without email (400)', as: 'root' as const, body: { ereaderDevices: [{ name: 'A' }] } },
    { name: 'ereader devices for other users (400)', as: 'root' as const, body: { ereaderDevices: [{ name: 'A', email: 'a@example.com', availabilityOption: 'specificUsers', users: [userId] }] } },
    { name: 'ereader devices with a duplicate name (400)', as: 'root' as const, body: { ereaderDevices: [{ name: 'Kindle', email: 'a@example.com', availabilityOption: 'specificUsers', users: [rootId] }] } },
    { name: 'ereader devices, add own', as: 'root' as const, body: { ereaderDevices: [{ name: 'Root Reader', email: 'root@example.com', availabilityOption: 'specificUsers', users: [rootId] }] } },
    { name: 'ereader devices, same again (no change)', as: 'root' as const, body: { ereaderDevices: [{ name: 'Root Reader', email: 'root@example.com', availabilityOption: 'specificUsers', users: [rootId] }] } },
    { name: 'ereader devices, remove own', as: 'root' as const, body: { ereaderDevices: [] } }
  ].map((c): ContractCase => ({ name: `me: ${c.name}`, method: 'POST', path: '/api/me/ereader-devices', as: c.as, body: c.body, allow: ['/settings/2/updatedAt' /* request time */, '/settings/0/value', '/settings/0/updatedAt' /* server-settings: each server's own version, written at startup; these routes never touch it */], mutates: true, pairGroup: 'me: ereader devices', dbTables: ['settings'] }))
]
