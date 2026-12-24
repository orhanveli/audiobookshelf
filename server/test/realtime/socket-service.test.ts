import { describe, expect, spyOn, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { users } from '../../src/db/schema'
import { logSinks } from '../../src/lib/log-sinks'
import { logger } from '../../src/lib/logger'
import type { PortContext } from '../../src/ports/context'
import { CoverSearch } from '../../src/realtime/cover-search'
import { SocketService } from '../../src/realtime/socket-service'
import { libraryItemToOldJSONExpanded } from '../../src/serializers/library-item'
import { userToJSONForPublic } from '../../src/services/playback/sessions'
import type { AuthedUser } from '../../src/services/tokens'
import { logs, useTempDir } from '../auth/helpers'
import { until } from '../helpers/until'
import { type ClientSocket, nextEvent, record, roundTrip, startSockets, useSocketCleanup, wire } from './socket-helpers'

useTempDir()
useSocketCleanup()

const LOG_ENTRY_KEYS = ['timestamp', 'source', 'message', 'levelName', 'level']
const BOOK_1 = '7ae8a326-77b4-473d-910c-7a76794365a2' // tagged "adult"
const BOOK_SOLO = '9275ed7d-aa96-41ba-a0dd-f71f665031c8' // explicit

describe('auth', () => {
  test('auth with a valid token emits init { userId, username } to a user and { userId, username, usersOnline } to an admin', async () => {
    const s = await startSockets()
    const user = (await s.deps.users.getByUsername('user'))!
    const admin = (await s.deps.users.getByUsername('admin'))!
    const asUser = await s.authed('user')
    expect(Object.keys(asUser.init)).toEqual(['userId', 'username'])
    expect(asUser.init).toEqual({ userId: user.id, username: 'user' })

    const asAdmin = await s.authed('admin')
    expect(Object.keys(asAdmin.init)).toEqual(['userId', 'username', 'usersOnline'])
    const sessions = s.deps.areas.playback.playbackSessions.sessions
    const fresh = async (username: string) => (await s.deps.users.getByUsername(username))!
    expect(asAdmin.init).toEqual({
      userId: admin.id,
      username: 'admin',
      usersOnline: wire([
        { ...userToJSONForPublic(await fresh('user'), sessions), connections: 1 },
        { ...userToJSONForPublic(await fresh('admin'), sessions), connections: 1 }
      ])
    })
    expect(Object.keys((asAdmin.init.usersOnline as object[])[0]!)).toEqual(['id', 'username', 'type', 'session', 'lastSeen', 'createdAt', 'connections'])
  })

  test('auth emits user_online to admins only, with userToJSONForPublic of the user', async () => {
    const s = await startSockets()
    const admin = await s.authed('admin')
    const root = await s.authed('root')
    const other = await s.authed('guest')
    const seenByOther = record(other.socket)
    const before = (await s.deps.users.getByUsername('user'))!
    const online = [nextEvent(admin.socket, 'user_online'), nextEvent(root.socket, 'user_online')]
    await s.authed('user')
    const expected = wire(userToJSONForPublic(before, s.deps.areas.playback.playbackSessions.sessions))
    expect(await Promise.all(online)).toEqual([expected, expected])
    await roundTrip(other.socket)
    expect(seenByOther).toEqual([])
  })

  test('disconnect of an authed socket emits user_offline to admins', async () => {
    const s = await startSockets()
    const admin = await s.authed('admin')
    const asUser = await s.authed('user')
    const offline = nextEvent(admin.socket, 'user_offline')
    asUser.socket.disconnect()
    const user = (await s.deps.users.getByUsername('user'))!
    expect(await offline).toEqual(wire(userToJSONForPublic(user, s.deps.areas.playback.playbackSessions.sessions)))
    expect(s.sockets.getUsersOnline()).toHaveLength(1)
  })

  test('disconnect of an unauthed socket emits nothing', async () => {
    const s = await startSockets()
    const admin = await s.authed('admin')
    const seen = record(admin.socket)
    const unauthed = await s.connected()
    const line = `[SocketAuthority] Unauth socket ${unauthed.id} disconnected (Reason: client namespace disconnect)`
    unauthed.disconnect()
    // wait until the server has run its disconnect handler (it logs this line), then flush the admin's connection
    for (let i = 0; i < 200 && !logs.info.mock.calls.some((c) => c[1] === line); i++) await Bun.sleep(5)
    expect(logs.info.mock.calls.some((c) => c[1] === line)).toBe(true)
    await roundTrip(admin.socket)
    expect(seen).toEqual([])
  })

  test('a bad token emits auth_failed { message: "Invalid token" }; the socket stays connected and unauthed', async () => {
    const s = await startSockets()
    const socket = await s.connected()
    const failed = nextEvent(socket, 'auth_failed')
    socket.emit('auth', 'garbage')
    expect(await failed).toEqual({ message: 'Invalid token' })
    expect(socket.connected).toBe(true)
    const seen = record(socket)
    s.sockets.emitter('anything', 1)
    await roundTrip(socket)
    expect(seen).toEqual([])
  })

  test("auth updates the user's lastSeen", async () => {
    const s = await startSockets()
    const before = Date.now()
    await s.authed('user')
    const lastSeen = (await s.deps.users.getByUsername('user'))!.lastSeen!
    expect(lastSeen.valueOf()).toBeGreaterThanOrEqual(before - 1)
    expect(lastSeen.valueOf()).toBeLessThanOrEqual(Date.now())
  })

  test('auth again on the same socket answers init again and admins get user_online again', async () => {
    const s = await startSockets()
    const admin = await s.authed('admin')
    const asUser = await s.authed('user')
    const online = nextEvent(admin.socket, 'user_online')
    const init = nextEvent(asUser.socket, 'init')
    asUser.socket.emit('auth', await s.token('user'))
    expect(await init).toEqual(asUser.init)
    expect(await online).toMatchObject({ username: 'user' })
  })
})

describe('mount paths and transports', () => {
  test('both mount paths connect when routerBasePath is set', async () => {
    const s = await startSockets()
    for (const path of ['/socket.io/', '/audiobookshelf/socket.io/']) expect((await s.authed('user', path)).init.username).toBe('user')
  })

  test('only /socket.io/ when routerBasePath is empty', async () => {
    const s = await startSockets({ env: { ROUTER_BASE_PATH: '' } })
    expect((await s.authed('user', '/socket.io/')).init.username).toBe('user')
    await expect(s.connected('/audiobookshelf/socket.io/')).rejects.toThrow()
  })

  test('every path under a mount reaches its engine, as engine.io matches the prefix; other paths are not handled', async () => {
    const s = await startSockets()
    const get = (path: string) => fetch(`http://localhost:${s.server.port}${path}`)
    for (const path of ['/socket.io/other', '/audiobookshelf/socket.io/other']) {
      const res = await get(path)
      expect([res.status, await res.json()]).toEqual([400, { code: 0, message: 'Transport unknown' }])
    }
    for (const path of ['/socket.io', '/audiobookshelf/socket.iox/', '/api/socket.io/']) expect((await get(path)).status).toBe(404)
  })

  test('CORS answers origin * on both mounts, as legacy sets it', async () => {
    const s = await startSockets()
    for (const path of ['/socket.io/', '/audiobookshelf/socket.io/']) {
      const res = await fetch(`http://localhost:${s.server.port}${path}?EIO=4&transport=polling`, { headers: { Origin: 'http://x.example' } })
      expect(res.status).toBe(200)
      expect(res.headers.get('access-control-allow-origin')).toBe('*')
      const preflight = await fetch(`http://localhost:${s.server.port}${path}?EIO=4&transport=polling`, { method: 'OPTIONS', headers: { Origin: 'http://x.example', 'Access-Control-Request-Method': 'POST' } })
      expect(preflight.headers.get('access-control-allow-origin')).toBe('*')
      expect(preflight.headers.get('access-control-allow-methods')).toBe('GET,POST')
    }
  })

  test('both transports work', async () => {
    const s = await startSockets()
    for (const transports of [['polling'], ['websocket']] as const) {
      const { socket } = await s.authed('user', '/audiobookshelf/socket.io/', [...transports])
      expect(socket.io.engine.transport.name).toBe(transports[0])
      await roundTrip(socket)
    }
  })
})

describe('emitters', () => {
  test('emitter skips unauthed sockets and applies the filter', async () => {
    const s = await startSockets()
    const user = await s.authed('user')
    const admin = await s.authed('admin')
    const unauthed = await s.connected()
    const seen = [record(user.socket), record(admin.socket), record(unauthed)]
    s.sockets.emitter('evt', { a: 1 })
    s.sockets.emitter('only_admins', 2, (u) => u.type === 'admin')
    for (const socket of [user.socket, admin.socket, unauthed]) await roundTrip(socket)
    expect(seen).toEqual([[['evt', { a: 1 }]], [['evt', { a: 1 }], ['only_admins', 2]], []])
  })

  test('clientEmitter reaches every socket of that user', async () => {
    const s = await startSockets()
    const a = await s.authed('user')
    const b = await s.authed('user')
    const other = await s.authed('guest')
    const seen = [record(a.socket), record(b.socket), record(other.socket)]
    s.sockets.clientEmitter(a.init.userId as string, 'evt', 'x')
    s.sockets.clientEmitter('nobody', 'evt', 'y')
    for (const socket of [a.socket, b.socket, other.socket]) await roundTrip(socket)
    expect(seen).toEqual([[['evt', 'x']], [['evt', 'x']], []])
  })

  test('adminEmitter reaches admin and root only', async () => {
    const s = await startSockets()
    const clients = await Promise.all(['user', 'admin', 'root', 'guest'].map((u) => s.authed(u)))
    const seen = clients.map((c) => record(c.socket))
    s.sockets.adminEmitter('evt', 1)
    for (const c of clients) await roundTrip(c.socket)
    expect(seen).toEqual([[], [['evt', 1]], [['evt', 1]], []])
  })

  test('libraryItemEmitter sends libraryItemToOldJSONExpanded only to users who can access the item', async () => {
    const s = await startSockets()
    const user = await s.authed('user')
    const tagged = await s.authed('tagged')
    const seen = [record(user.socket), record(tagged.socket)]
    const item = (await s.deps.libraryItems.getExpandedById(BOOK_1))!
    s.sockets.libraryItemEmitter('item_updated', item)
    for (const c of [user, tagged]) await roundTrip(c.socket)
    expect(seen).toEqual([[['item_updated', wire(libraryItemToOldJSONExpanded(item))]], []])
  })

  test('libraryItemsEmitter sends each user only their accessible items and nothing when none are', async () => {
    const s = await startSockets()
    const clients = await Promise.all(['user', 'restricted', 'tagged'].map((u) => s.authed(u)))
    const seen = clients.map((c) => record(c.socket))
    const book1 = (await s.deps.libraryItems.getExpandedById(BOOK_1))!
    const solo = (await s.deps.libraryItems.getExpandedById(BOOK_SOLO))!
    s.sockets.libraryItemsEmitter('items_updated', [book1, solo])
    for (const c of clients) await roundTrip(c.socket)
    const json = (i: typeof book1) => wire(libraryItemToOldJSONExpanded(i))
    expect(seen).toEqual([[['items_updated', [json(book1), json(solo)]]], [['items_updated', [json(book1)]]], []])
  })

  test('getUsersOnline counts connections per user', async () => {
    const s = await startSockets()
    await s.authed('user')
    await s.authed('user')
    await s.connected()
    const online = s.sockets.getUsersOnline() as Array<{ username: string; connections: number }>
    expect(online.map((u) => [u.username, u.connections])).toEqual([['user', 2]])
  })
})

describe('usersChanged', () => {
  /** Writes to the row of `username`, as a route does, and says so. */
  async function change(s: Awaited<ReturnType<typeof startSockets>>, username: string, fields: Partial<typeof users.$inferInsert>) {
    const user = (await s.deps.users.getByUsername(username))!
    await s.deps.db.update(users).set(fields).where(eq(users.id, user.id))
    s.sockets.usersChanged(user.id)
    return user
  }
  const closed = (socket: ClientSocket) => new Promise<string>((resolve) => socket.once('disconnect', resolve))

  test('new permissions count for the next event, on every socket of the user', async () => {
    const s = await startSockets()
    const [one, two] = [await s.authed('user'), await s.authed('user')]
    const seen = [record(one.socket), record(two.socket)]
    const filter = (user: AuthedUser) => !!user.permissions?.accessExplicitContent
    const { permissions } = (await s.deps.users.getByUsername('user'))!
    await change(s, 'user', { permissions: { ...permissions!, accessExplicitContent: true } })
    s.sockets.emitter('before', 1, filter)
    await change(s, 'user', { permissions: { ...permissions!, accessExplicitContent: false } })
    s.sockets.emitter('after', 1, filter)
    await Promise.all([roundTrip(one.socket), roundTrip(two.socket)])
    expect(seen).toEqual([[['before', 1]], [['before', 1]]])
  })

  test('an admin made a user gets no admin event and no log line any more; a user made admin does', async () => {
    const s = await startSockets()
    const [admin, user] = [await s.authed('admin'), await s.authed('user')]
    admin.socket.emit('set_log_listener', 2)
    await roundTrip(admin.socket)
    const seen = [record(admin.socket), record(user.socket)]
    await change(s, 'admin', { type: 'user' })
    await change(s, 'user', { type: 'admin' })
    logger.info('secret line')
    s.sockets.adminEmitter('for_admins', 1)
    await Promise.all([roundTrip(admin.socket), roundTrip(user.socket)])
    expect(seen).toEqual([[], [['for_admins', 1]]])
  })

  test.each(['deactivated', 'deleted'])('the sockets of a %s user are closed and get nothing more; other users stay', async (how) => {
    const s = await startSockets()
    const [one, two, admin] = [await s.authed('user'), await s.authed('user'), await s.authed('admin')]
    const seen = [record(one.socket), record(two.socket)]
    const gone = Promise.all([closed(one.socket), closed(two.socket)])
    if (how === 'deactivated') await change(s, 'user', { isActive: false })
    else {
      const user = (await s.deps.users.getByUsername('user'))!
      s.deps.areas.usersAuth.usersAdmin.delete(user)
      s.sockets.usersChanged(user.id)
    }
    s.sockets.emitter('later', 1)
    expect(await gone).toEqual(['io server disconnect', 'io server disconnect'])
    expect(seen).toEqual([[], []])
    expect(s.sockets.getUsersOnline()).toMatchObject([{ username: 'admin' }])
    expect(admin.socket.connected).toBe(true)
  })

  test('without an id it reads the users of all sockets again', async () => {
    const s = await startSockets()
    const [user, guest] = [await s.authed('user'), await s.authed('guest')]
    await s.deps.db.update(users).set({ isActive: false }).where(eq(users.username, 'guest'))
    await s.deps.db.update(users).set({ type: 'admin' }).where(eq(users.username, 'user'))
    const gone = closed(guest.socket)
    s.sockets.usersChanged()
    await gone
    const got = nextEvent(user.socket, 'for_admins')
    s.sockets.adminEmitter('for_admins', 1)
    expect(await got).toBe(1)
  })

  test.each([
    ['deactivated', { isActive: false }],
    ['made a user', { type: 'user' as const }]
  ])('an admin %s while the token is being checked is not let in as an active admin', async (how, fields) => {
    const s = await startSockets()
    const verify = s.ctx.tokens.verifySocketToken.bind(s.ctx.tokens)
    const spy = spyOn(s.ctx.tokens, 'verifySocketToken').mockImplementation(async (token) => {
      const result = await verify(token)
      await change(s, 'admin', fields)
      return result
    })
    try {
      const socket = await s.connected()
      const events = record(socket)
      socket.emit('auth', await s.token('admin'))
      await until(() => events.length > 0)
      if (how === 'deactivated') expect(events).toEqual([['auth_failed', { message: 'Invalid user' }]])
      else expect(events).toEqual([['init', { userId: (await s.deps.users.getByUsername('admin'))!.id, username: 'admin' }]])
    } finally {
      spy.mockRestore()
    }
  })
})

describe('client events', () => {
  test('ping is answered with pong', async () => {
    const s = await startSockets()
    const socket = await s.connected()
    const pong = nextEvent(socket, 'pong')
    socket.emit('ping')
    expect(await pong).toBeUndefined()
  })

  test('message_all_users from an admin emits admin_message with payload.message (or "") to every authed client; from a user nothing', async () => {
    const s = await startSockets()
    const admin = await s.authed('admin')
    const user = await s.authed('user')
    const unauthed = await s.connected()
    const seen = [record(admin.socket), record(user.socket), record(unauthed)]
    admin.socket.emit('message_all_users', { message: 'hello' })
    admin.socket.emit('message_all_users', {})
    admin.socket.emit('message_all_users') // legacy throws reading `payload.message` of undefined: nothing is sent
    user.socket.emit('message_all_users', { message: 'nope' })
    await roundTrip(admin.socket)
    await roundTrip(user.socket)
    await roundTrip(unauthed)
    const sent: Array<[string, ...unknown[]]> = [
      ['admin_message', 'hello'],
      ['admin_message', '']
    ]
    expect(seen).toEqual([sent, sent, []])
  })

  test('cancel_scan from an admin calls ports.scan.setCancelLibraryScan(id); from a user it does not', async () => {
    const s = await startSockets()
    const admin = await s.authed('admin')
    const user = await s.authed('user')
    user.socket.emit('cancel_scan', 'lib-user')
    admin.socket.emit('cancel_scan', 'lib-admin')
    await roundTrip(user.socket)
    await roundTrip(admin.socket)
    expect(s.calls.filter((c) => c.port === 'scan')).toEqual([{ port: 'scan', method: 'setCancelLibraryScan', args: ['lib-admin'] }])
  })

  test('set_log_listener(2) from an admin delivers later log lines at INFO and above; bad levels and users are ignored; remove and disconnect stop delivery', async () => {
    const s = await startSockets()
    const admin = await s.authed('admin')
    const user = await s.authed('user')
    const badString = await s.authed('root')
    const badNumber = await s.authed('root')
    const logsOf = (socket: typeof admin.socket) => {
      const seen: Array<Record<string, unknown>> = []
      socket.on('log', (entry: Record<string, unknown>) => {
        if (String(entry.message).startsWith('probe')) seen.push(entry)
      })
      return seen
    }
    const seen = [admin, user, badString, badNumber].map((c) => logsOf(c.socket))
    admin.socket.emit('set_log_listener', 2)
    user.socket.emit('set_log_listener', 2)
    badString.socket.emit('set_log_listener', '2')
    badNumber.socket.emit('set_log_listener', 7)
    for (const c of [admin, user, badString, badNumber]) await roundTrip(c.socket)

    logger.debug('probe debug')
    logger.info('probe info')
    logger.warn('probe warn')
    for (const c of [admin, user, badString, badNumber]) await roundTrip(c.socket)
    expect(seen[0]!.map((e) => [e.message, e.levelName, e.level])).toEqual([
      ['probe info', 'INFO', 2],
      ['probe warn', 'WARN', 3]
    ])
    expect(Object.keys(seen[0]![0]!)).toEqual(LOG_ENTRY_KEYS)
    expect(seen.slice(1)).toEqual([[], [], []])

    admin.socket.emit('remove_log_listener')
    await roundTrip(admin.socket)
    logger.info('probe after remove')
    await roundTrip(admin.socket)
    expect(seen[0]).toHaveLength(2)

    // a listener dies with its socket
    const again = await s.authed('admin')
    const seenAgain = logsOf(again.socket)
    again.socket.emit('set_log_listener', 2)
    await roundTrip(again.socket)
    const removed = spyOn(logSinks, 'removeListener')
    const againId = again.socket.id
    const offline = nextEvent(admin.socket, 'user_offline')
    again.socket.disconnect()
    await offline
    expect(removed).toHaveBeenCalledWith(againId)
    removed.mockRestore()
    expect(seenAgain).toEqual([])
  })
})

describe('stop', () => {
  test('stop before start resolves and does nothing', async () => {
    const s = await startSockets()
    const fresh = new SocketService(s.ctx)
    const timeout = Bun.sleep(2000).then(() => 'hung')
    expect(await Promise.race([fresh.stop().then(() => 'stopped'), timeout])).toBe('stopped')
  })

  test('stop aborts running cover searches, clearing their provider timers', async () => {
    const aborted = spyOn(CoverSearch.prototype, 'abortAll')
    try {
      const s = await startSockets()
      await s.stop()
      expect(aborted).toHaveBeenCalledTimes(1)
    } finally {
      aborted.mockRestore()
    }
  })

  test('stop closes both servers and disconnects clients', async () => {
    const s = await startSockets()
    const a = await s.authed('user', '/socket.io/')
    const b = await s.authed('user', '/audiobookshelf/socket.io/', ['polling'])
    const gone = [nextEvent(a.socket, 'disconnect'), nextEvent(b.socket, 'disconnect')]
    await s.stop()
    await Promise.all(gone)
    expect(s.sockets.getUsersOnline()).toEqual([])
  })
})
