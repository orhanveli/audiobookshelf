import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { Actor, ContractCase } from '../src/types'

// Ids come from the committed fixture so a rebuilt fixture keeps the cases valid.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const userIdOf = (username: string) => db.query<{ id: string }, [string]>('SELECT id FROM users WHERE username = ?').get(username)!.id
const rootId = userIdOf('root')
const adminId = userIdOf('admin')
const userId = userIdOf('user') // has progress, bookmarks, playback sessions and a playlist
const restrictedId = userIdOf('restricted')
const guestId = userIdOf('guest')
const booksLibrary = db.query<{ id: string }, [string]>('SELECT id FROM libraries WHERE name = ?').get('Books')!.id
// Row index (rowid order, as dbTables snapshots) of each of `user`'s playback sessions.
const userSessionRows = db
  .query<{ userId: string | null }, []>('SELECT userId FROM playbackSessions ORDER BY rowid')
  .all()
  .flatMap((r, i) => (r.userId === userId ? [i] : []))
const userCount = db.query<{ n: number }, []>('SELECT count(*) AS n FROM users').get()!.n
db.close()

const unknown = '00000000-0000-4000-8000-000000000000'
const actors: Actor[] = ['root', 'admin', 'user', 'restricted', 'guest', 'tagged', 'apikey', 'anon']
const perActor = (label: string, p: string, extra: Partial<ContractCase> = {}): ContractCase[] =>
  actors.map((as) => ({ name: `users: ${label} as ${as}`, method: 'GET', path: p, as, ...extra }))

// A created user: random uuid, old token signed with it, creation time; the row also has a bcrypt hash with a random salt.
const newUserRow = (i: number) => [`/users/${i}/id`, `/users/${i}/pash`, `/users/${i}/token`, `/users/${i}/createdAt`, `/users/${i}/updatedAt`]
const created = [...newUserRow(userCount), ...newUserRow(userCount + 1)]
const createGroup: Partial<ContractCase> = { mutates: true, pairGroup: 'users: create', dbTables: ['users'], allow: ['/user/id', '/user/token', '/user/createdAt', ...created] }
const updated = (row: number) => `/users/${row}/updatedAt` // request time on each server
// Rows written at request time in this group: root (0), user (2), guest (4).
const updateGroup: Partial<ContractCase> = { mutates: true, pairGroup: 'users: update', dbTables: ['users'] }
const passwordGroup: Partial<ContractCase> = { mutates: true, pairGroup: 'users: password', dbTables: ['users'] }
// Deleting `user`: its playlists and progress go, its playback sessions keep their rows with `userId` null (Sequelize's `update` stamps updatedAt).
const deleteGroup: Partial<ContractCase> = {
  mutates: true,
  pairGroup: 'users: delete',
  dbTables: ['users', 'playlists', 'playlistMediaItems', 'playbackSessions', 'mediaProgresses'],
  allow: userSessionRows.map((i) => `/playbackSessions/${i}/updatedAt`)
}

export const cases: ContractCase[] = [
  // Reads: admin or up only; a user's own GET /users/:id is still 403 (findOne checks isAdminOrUp after the middleware).
  ...perActor('list', '/api/users'),
  { name: 'users: list with latestSession as root', method: 'GET', path: '/api/users?include=latestSession', as: 'root' },
  { name: 'users: list with latestSession as admin', method: 'GET', path: '/api/users?include=latestSession, other', as: 'admin' },
  ...perActor('get user', `/api/users/${userId}`),
  { name: 'users: get self as user (403)', method: 'GET', path: `/api/users/${userId}`, as: 'user' },
  { name: 'users: get root as admin (token hidden)', method: 'GET', path: `/api/users/${rootId}`, as: 'admin' },
  { name: 'users: get root as root', method: 'GET', path: `/api/users/${rootId}`, as: 'root' },
  { name: 'users: get unknown as admin (404)', method: 'GET', path: `/api/users/${unknown}`, as: 'admin' },
  { name: 'users: get unknown as user (403)', method: 'GET', path: `/api/users/${unknown}`, as: 'user' },
  ...perActor('listening sessions', `/api/users/${userId}/listening-sessions`),
  { name: 'users: listening sessions second page as user', method: 'GET', path: `/api/users/${userId}/listening-sessions?itemsPerPage=1&page=1`, as: 'user' },
  { name: 'users: listening sessions of unknown as admin (404)', method: 'GET', path: `/api/users/${unknown}/listening-sessions`, as: 'admin' },
  ...perActor('listening stats', `/api/users/${userId}/listening-stats`),
  { name: 'users: listening stats of admin as admin', method: 'GET', path: `/api/users/${adminId}/listening-stats`, as: 'admin' },

  // Create, composed: each case sees the users the earlier ones added.
  ...[
    {
      name: 'create user as admin',
      body: {
        username: 'newbie',
        password: 'newbie-pw',
        type: 'user',
        email: 'newbie@example.com',
        isActive: true,
        // `bogus` is not a permission and `update` is not a boolean: both are skipped with a warning.
        permissions: { download: false, upload: true, bogus: true, update: 'yes', librariesAccessible: [booksLibrary] },
        itemTagsSelected: ['adult']
      }
    },
    { name: 'create guest as root (defaults, inactive)', as: 'root' as const, body: { username: 'visitor', password: 'visitor-pw', type: 'guest', email: 5, librariesAccessible: 'nope' } },
    { name: 'create with a taken username (400)', body: { username: 'user', password: 'x' } },
    { name: 'create without a password (400)', body: { username: 'nopw' } },
    { name: 'create with a non-string username (400)', body: { username: 5, password: 'x' } },
    { name: 'create a root user (400)', body: { username: 'root2', password: 'x', type: 'root' } },
    { name: 'create as user (403)', as: 'user' as const, body: { username: 'sneaky', password: 'x' } },
    { name: 'create with a taken username as apikey (400)', as: 'apikey' as const, body: { username: 'user', password: 'x' } }
  ].map((c): ContractCase => ({ name: `users: ${c.name}`, method: 'POST', path: '/api/users', as: c.as ?? 'admin', body: c.body, ...createGroup })),
  { name: 'users: list after create as admin', method: 'GET', path: '/api/users', as: 'admin', ...createGroup },

  // Update, composed.
  ...[
    {
      name: 'update permissions, email and lastSeen',
      id: userId,
      body: {
        permissions: { download: false, accessAllLibraries: false, bogus: true, update: 'x', itemTagsSelected: ['adult'] },
        librariesAccessible: [booksLibrary],
        email: 'user@example.com',
        isActive: true,
        lastSeen: 1700000000000
      }
    },
    { name: 'update with no changes', id: userId, body: {} },
    { name: 'update guest type and deactivate', id: guestId, body: { type: 'user', isActive: false } },
    // Legacy's BOOLEAN sanitizer makes 'false' false: the user stays inactive and save() writes nothing. That no-write is not visible
    // here (the deactivation above already left a different updatedAt on each server, hence updated(4)); test/users-auth/users-admin.test.ts pins it.
    { name: "update inactive guest with isActive 'false'", id: guestId, body: { isActive: 'false' } },
    // A kept '0' is stored as 0 by the column's affinity (P2-R33): still inactive; the answer echoes '0'.
    { name: "update inactive guest with isActive '0'", id: guestId, body: { isActive: '0' } },
    { name: 'update root as admin (403)', id: rootId, body: { email: 'x@example.com' } },
    { name: 'update self as user (403)', id: userId, body: { email: 'x@example.com' }, as: 'user' as const },
    { name: 'update other as user (403)', id: adminId, body: { email: 'x@example.com' }, as: 'user' as const },
    { name: 'update unknown (404)', id: unknown, body: { email: 'x@example.com' } },
    { name: 'update pash (400)', id: userId, body: { pash: 'x' } },
    { name: 'update bookmarks (400)', id: userId, body: { bookmarks: [] } },
    { name: 'update with a non-string email (400)', id: userId, body: { email: 5 } },
    { name: 'update with a non-string username (400)', id: userId, body: { username: 5 } },
    { name: 'update to root type (400)', id: userId, body: { type: 'root' } },
    { name: 'update with string permissions (400)', id: userId, body: { permissions: 'all' } },
    { name: 'update to a taken username (400)', id: userId, body: { username: 'admin' } },
    { name: 'update root as root (type ignored)', id: rootId, body: { type: 'user', email: 'root@example.com' }, as: 'root' as const }
  ].map(
    (c): ContractCase => ({
      name: `users: ${c.name}`,
      method: 'PATCH',
      path: `/api/users/${c.id}`,
      as: c.as ?? 'admin',
      body: c.body,
      ...updateGroup,
      allow: [updated(0), updated(2), updated(4)]
    })
  ),

  // Password and username changes drop the user's sessions; the acting user's own session is rotated (cookie set).
  { name: 'users: change password of user as admin', method: 'PATCH', path: `/api/users/${userId}`, as: 'admin', body: { password: 'user-new-pw' }, ...passwordGroup, allow: ['/users/2/pash' /* bcrypt salt */, updated(2)] },
  { name: 'users: sessions of user after the change (none)', method: 'GET', path: '/api/me/sessions', as: 'user', ...passwordGroup, allow: ['/users/2/pash', updated(2)] },
  {
    name: 'users: change own password as admin keeps the current session',
    method: 'PATCH',
    path: `/api/users/${adminId}`,
    as: 'admin',
    headers: { 'x-refresh-token': '{{refreshToken}}' },
    body: { password: 'admin-new-pw' },
    ...passwordGroup,
    allow: ['/users/1/pash', '/users/2/pash' /* bcrypt salt */, updated(1), updated(2)]
  },
  {
    name: 'users: sessions of admin after the change (rotated one left)',
    method: 'GET',
    path: '/api/me/sessions',
    as: 'admin',
    ...passwordGroup,
    allow: ['/sessions/0/id', '/sessions/0/createdAt', '/sessions/0/updatedAt' /* the login's session: random id, login time */, '/users/1/pash', '/users/2/pash', updated(1), updated(2)]
  },
  {
    name: 'users: rename restricted as admin (new token)',
    method: 'PATCH',
    path: `/api/users/${restrictedId}`,
    as: 'admin',
    body: { username: 'renamed' },
    ...passwordGroup,
    allow: ['/user/token', '/users/3/token' /* signed at a different second */, '/users/1/pash', '/users/2/pash', updated(1), updated(2), updated(3)]
  },
  {
    name: 'users: sessions of restricted after the rename (none)',
    method: 'GET',
    path: '/api/me/sessions',
    as: 'restricted',
    ...passwordGroup,
    allow: ['/users/3/token', '/users/1/pash', '/users/2/pash', updated(1), updated(2), updated(3)]
  },

  // Delete, composed: refusals first, then `user` goes.
  ...[
    { name: 'delete self as admin (400)', id: adminId },
    { name: 'delete root as admin (403)', id: rootId },
    { name: 'delete as user (403)', id: restrictedId, as: 'user' as const },
    { name: 'delete unknown (404)', id: unknown },
    { name: 'delete user as admin', id: userId }
  ].map((c): ContractCase => ({ name: `users: ${c.name}`, method: 'DELETE', path: `/api/users/${c.id}`, as: c.as ?? 'admin', ...deleteGroup })),
  { name: 'users: list after delete as admin', method: 'GET', path: '/api/users', as: 'admin', ...deleteGroup },

  // No fixture user is linked to OpenID: unlinking answers 200 without a change.
  ...[
    { name: 'openid unlink as admin', id: userId },
    { name: 'openid unlink root as root', id: rootId, as: 'root' as const },
    { name: 'openid unlink self as user (403)', id: userId, as: 'user' as const },
    { name: 'openid unlink unknown (404)', id: unknown }
  ].map((c): ContractCase => ({ name: `users: ${c.name}`, method: 'PATCH', path: `/api/users/${c.id}/openid-unlink`, as: c.as ?? 'admin', mutates: true, pairGroup: 'users: openid unlink', dbTables: ['users'] }))
]
