import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { SocketCase, SocketClientSpec } from '../src/types'

// Book 1 is tagged `adult`, so `tagged` cannot see it (contract/cases/items-write.ts).
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const book1 = db.query<{ id: string }, [string]>('SELECT id FROM libraryItems WHERE title = ?').get('Book 1')!.id
db.close()

const authAs = (name: string, client: SocketClientSpec, allow: string[] = []): SocketCase => ({
  name: `sockets: auth: ${name}`,
  clients: { c: client },
  steps: [{ connect: 'c' }, { client: 'c', waitFor: 'init' }],
  record: { c: ['init'] },
  allow
})
// Both servers write the wall clock into lastSeen on auth; the admin's init lists itself.
const initLastSeen = ['/c/0/args/0/usersOnline/0/lastSeen']
const failed = (name: string, authToken: string): SocketCase => ({
  name: `sockets: auth: ${name}`,
  clients: { c: { as: 'user', authToken } },
  steps: [{ connect: 'c' }, { client: 'c', waitFor: 'auth_failed' }]
})

export const socketCases: SocketCase[] = [
  // Both mount paths x both transports (Review Focus: mobile app behind a reverse proxy falling back to long polling).
  authAs('root on base path, websocket', { as: 'root', transport: 'websocket' }, initLastSeen),
  authAs('root on base path, polling', { as: 'root', transport: 'polling' }, initLastSeen),
  authAs('root on root path, websocket', { as: 'root', mount: 'root', transport: 'websocket' }, initLastSeen),
  authAs('root on root path, polling', { as: 'root', mount: 'root', transport: 'polling' }, initLastSeen),
  authAs('user gets init without usersOnline', { as: 'user' }),
  authAs('apikey actor', { as: 'apikey' }, initLastSeen),
  failed('refresh token → Invalid token', '{{refreshToken}}'),
  failed('garbage → Invalid token', 'garbage'),
  {
    name: 'sockets: auth: re-auth on the same socket gets init again',
    clients: { c: { as: 'user' } },
    steps: [{ connect: 'c' }, { client: 'c', waitFor: 'init' }, { client: 'c', emit: 'auth', args: ['{{accessToken}}'] }, { client: 'c', waitFor: 'init' }]
  },

  {
    name: 'sockets: presence: admin sees user_online then user_offline for user',
    clients: { admin: { as: 'admin' }, user: { as: 'user' } },
    steps: [{ connect: 'admin' }, { client: 'admin', waitFor: 'init' }, { connect: 'user' }, { client: 'admin', waitFor: 'user_online' }, { client: 'admin', waitFor: 'user_online' }, { client: 'user', waitFor: 'init' }, { disconnect: 'user' }, { client: 'admin', waitFor: 'user_offline' }],
    mutates: true,
    dbTables: ['users'],
    allow: [
      // Wall clock: the admin's own lastSeen in its init, the user's in user_offline (legacy sends the in-memory user it just stamped).
      '/admin/1/args/0/usersOnline/0/lastSeen',
      '/admin/3/args/0/lastSeen',
      // Wall clock: lastSeen and updatedAt written on auth (users rows: root, admin, user, ...).
      '/users/1/lastSeen',
      '/users/1/updatedAt',
      '/users/2/lastSeen',
      '/users/2/updatedAt'
    ]
  },

  {
    name: 'sockets: ping: pong',
    clients: { c: { as: 'user' } },
    steps: [{ connect: 'c' }, { client: 'c', waitFor: 'init' }, { client: 'c', emit: 'ping' }, { client: 'c', waitFor: 'pong' }]
  },
  {
    name: 'sockets: message_all_users: admin → admin_message to user',
    clients: { admin: { as: 'admin' }, user: { as: 'user' } },
    steps: [{ connect: 'admin' }, { client: 'admin', waitFor: 'init' }, { connect: 'user' }, { client: 'user', waitFor: 'init' }, { client: 'admin', emit: 'message_all_users', args: [{ message: 'hello' }] }, { client: 'user', waitFor: 'admin_message' }, { client: 'admin', waitFor: 'admin_message' }],
    record: { admin: ['admin_message'], user: ['admin_message'] }
  },
  {
    name: 'sockets: message_all_users: user → nothing',
    clients: { user: { as: 'user' } },
    steps: [{ connect: 'user' }, { client: 'user', waitFor: 'init' }, { client: 'user', emit: 'message_all_users', args: [{ message: 'hello' }] }, { sleep: 500 }],
    record: { user: ['admin_message'] }
  },
  {
    name: 'sockets: cancel_scan: from a user is ignored',
    clients: { c: { as: 'user' } },
    steps: [{ connect: 'c' }, { client: 'c', waitFor: 'init' }, { client: 'c', emit: 'cancel_scan', args: ['00000000-0000-4000-8000-000000000000'] }, { sleep: 500 }]
  },
  {
    name: 'sockets: set_log_listener: invalid level ignored',
    clients: { c: { as: 'admin' } },
    // A user's media update is refused with an error log line; with no listener registered no `log` event follows.
    steps: [{ connect: 'c' }, { client: 'c', waitFor: 'init' }, { client: 'c', emit: 'set_log_listener', args: ['debug'] }, { http: { method: 'PATCH', path: `/api/items/${book1}/media`, as: 'user', body: { metadata: { title: 'X' } } } }, { sleep: 500 }],
    record: { c: ['log'] }
  },

  {
    name: 'sockets: items: item_updated reaches only clients that can see the item',
    clients: { admin: { as: 'admin' }, tagged: { as: 'tagged' } },
    steps: [{ connect: 'admin' }, { client: 'admin', waitFor: 'init' }, { connect: 'tagged' }, { client: 'tagged', waitFor: 'init' }, { http: { method: 'PATCH', path: `/api/items/${book1}/media`, as: 'admin', body: { metadata: { title: 'Book 1 Renamed' } } } }, { client: 'admin', waitFor: 'item_updated' }],
    record: { admin: ['item_updated'], tagged: ['item_updated'] },
    mutates: true,
    allow: [
      // Written at request time.
      '/admin/0/args/0/updatedAt'
    ]
  }
]
