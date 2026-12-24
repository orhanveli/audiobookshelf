import { Server as Engine } from '@socket.io/bun-engine'
import { eq } from 'drizzle-orm'
import { Server as IOServer, type Socket } from 'socket.io'
import { checkCanAccessLibraryItem, isAdminOrUp } from '../auth/item-access'
import { users, type UserRow } from '../db/schema'
import { logSinks } from '../lib/log-sinks'
import { logger, LogLevel } from '../lib/logger'
import type { LibraryItemExpanded, RealtimePort } from '../ports'
import type { PortContext } from '../ports/context'
import { libraryItemToOldJSONExpanded } from '../serializers/library-item'
import { userToJSONForPublic } from '../services/playback/sessions'
import type { AuthedUser } from '../services/tokens'
import { CoverSearch } from './cover-search'

/** Legacy `@typedef SocketClient`. `user` is the row as of the socket's last successful `auth` or `usersChanged`. */
interface SocketClient {
  id: string
  socket: Socket
  connected_at: number
  user?: UserRow
}

interface Mount {
  /** Legacy `io.path`, as its log lines print it. */
  path: string
  io: IOServer
  engine: Engine
}

const LOG_LEVELS: readonly number[] = Object.values(LogLevel)

/**
 * Legacy `SocketAuthority` (`SocketAuthority.js`): one Socket.IO server at `/socket.io/` and, when a router base path is set, a
 * second at `${routerBasePath}/socket.io/` for clients behind a reverse proxy; both share one client list.
 */
export class SocketService implements RealtimePort {
  private readonly clients = new Map<string, SocketClient>()
  private readonly mounts: Mount[]
  private readonly coverSearch: CoverSearch
  private started = false

  constructor(private readonly ctx: PortContext) {
    const basePath = ctx.config.routerBasePath
    const paths = ['/socket.io', ...(basePath ? [`${basePath}/socket.io`] : [])]
    // Socket.IO 4.8 defaults otherwise, as legacy sets nothing else.
    this.mounts = paths.map((path) => ({ path, io: new IOServer(), engine: new Engine({ path: `${path}/`, cors: { origin: '*', methods: ['GET', 'POST'] } }) }))
    this.coverSearch = new CoverSearch(ctx)
  }

  handleRequest(request: Request, server: Bun.Server<unknown>): Promise<Response> | undefined {
    const { pathname } = new URL(request.url)
    // engine.io's `attach` takes every request whose path starts with its own (`server.js` `check`).
    const mount = this.mounts.find((m) => pathname.startsWith(m.engine.opts.path))
    return mount?.engine.handleRequest(request, server as Parameters<Engine['handleRequest']>[1])
  }

  serveOptions(): { websocket: Bun.WebSocketHandler<unknown>; idleTimeout: number } {
    // bun-engine keeps each connection's transport on `ws.data`, so one engine's handler serves both.
    const { websocket, idleTimeout } = this.mounts[0]!.engine.handler()
    return { websocket: websocket as unknown as Bun.WebSocketHandler<unknown>, idleTimeout }
  }

  async start(): Promise<void> {
    this.started = true
    for (const { path, io, engine } of this.mounts) {
      io.bind(engine as never)
      io.on('connection', (socket) => this.onConnection(path, socket))
    }
  }

  /** Legacy `close()`; also ends running cover searches so their provider timers do not outlive the service. */
  async stop(): Promise<void> {
    // Never started (a signal during startup): nothing is bound, and socket.io's `close()` would throw on the missing engine.
    if (!this.started) return
    this.started = false
    this.coverSearch.abortAll()
    logger.info('[SocketAuthority] closing...')
    await Promise.all(
      this.mounts.map(
        ({ path, io }) =>
          new Promise<void>((resolve) => {
            logger.info(`[SocketAuthority] Closing Socket.IO server: ${path}`)
            io.close(() => {
              logger.info(`[SocketAuthority] Socket.IO server closed: ${path}`)
              resolve()
            })
          })
      )
    )
    logger.info('[SocketAuthority] closed')
  }

  getUsersOnline(): unknown[] {
    const online = new Map<string, Record<string, unknown> & { connections: number }>()
    for (const { user } of this.clients.values()) {
      if (!user) continue
      const entry = online.get(user.id)
      if (entry) entry.connections++
      else online.set(user.id, { ...this.publicUser(user), connections: 1 })
    }
    return [...online.values()]
  }

  emitter(event: string, data: unknown, filter?: (user: AuthedUser) => boolean): void {
    for (const { user, socket } of this.clients.values()) {
      if (!user || (filter && !filter(user))) continue
      socket.emit(event, data)
    }
  }

  clientEmitter(userId: string, event: string, data: unknown): void {
    const clients = [...this.clients.values()].filter((c) => c.user?.id === userId)
    if (!clients.length) {
      logger.debug(`[SocketAuthority] clientEmitter - no clients found for user ${userId}`)
      return
    }
    for (const { socket } of clients) socket.emit(event, data)
  }

  adminEmitter(event: string, data: unknown): void {
    for (const { user, socket } of this.clients.values()) if (user && isAdminOrUp(user)) socket.emit(event, data)
  }

  libraryItemEmitter(event: string, item: LibraryItemExpanded): void {
    for (const { user, socket } of this.clients.values()) {
      if (user && checkCanAccessLibraryItem(user, item)) socket.emit(event, libraryItemToOldJSONExpanded(item))
    }
  }

  libraryItemsEmitter(event: string, items: LibraryItemExpanded[]): void {
    for (const { user, socket } of this.clients.values()) {
      if (!user) continue
      const accessible = items.filter((item) => checkCanAccessLibraryItem(user, item))
      if (accessible.length) socket.emit(event, accessible.map(libraryItemToOldJSONExpanded))
    }
  }

  /** Reads the users of the open sockets again. Those of a user who is inactive or gone are closed: the web client and the apps then have to log in. */
  usersChanged(userId?: string): void {
    for (const client of [...this.clients.values()]) {
      if (!client.user || (userId && client.user.id !== userId)) continue
      const user = this.readUser(client.user.id)
      if (user?.isActive) {
        client.user = user
        if (!isAdminOrUp(user)) logSinks.removeListener(client.id)
      } else {
        logger.info(`[SocketAuthority] Closing socket ${client.id}: user "${client.user.username}" is not active or was deleted`)
        client.socket.disconnect(true)
      }
    }
  }

  private readUser(id: string): UserRow | undefined {
    return this.ctx.db.select().from(users).where(eq(users.id, id)).get()
  }

  private publicUser(user: UserRow) {
    return userToJSONForPublic(user, this.ctx.deps().areas.playback.playbackSessions.sessions)
  }

  private requireAdminSocket(socket: Socket, eventName: string): boolean {
    const user = this.clients.get(socket.id)?.user
    if (user && isAdminOrUp(user)) return true
    logger.warn(`[SocketAuthority] Unauthorized ${eventName} socket event from socket ${socket.id}`)
    return false
  }

  private onConnection(path: string, socket: Socket): void {
    this.clients.set(socket.id, { id: socket.id, socket, connected_at: Date.now() })
    logger.info(`[SocketAuthority] Socket Connected to ${path}`, socket.id)

    socket.on('auth', (token: unknown) => this.authenticateSocket(socket, token))

    socket.on('cancel_scan', (libraryId: string) => {
      if (!this.requireAdminSocket(socket, 'cancel_scan')) return
      logger.debug('[SocketAuthority] Cancel scan', libraryId)
      this.ctx.ports().scan.setCancelLibraryScan(libraryId)
    })

    socket.on('search_covers', (payload: unknown) => {
      this.handleCoverSearch(socket, payload).catch((error) => logger.error('[SocketAuthority] search_covers failed', error))
    })
    socket.on('cancel_cover_search', (requestId: string) => this.handleCancelCoverSearch(socket, requestId))

    socket.on('set_log_listener', (level: unknown) => {
      if (!this.requireAdminSocket(socket, 'set_log_listener')) return
      if (!Number.isInteger(level) || !LOG_LEVELS.includes(level as number)) {
        logger.warn(`[SocketAuthority] Invalid set_log_listener level from socket ${socket.id}`)
        return
      }
      logSinks.addListener(socket.id, level as number, (entry) => socket.emit('log', entry))
    })
    socket.on('remove_log_listener', () => logSinks.removeListener(socket.id))

    socket.on('disconnect', (reason: string) => {
      logSinks.removeListener(socket.id)
      const client = this.clients.get(socket.id)
      if (!client) {
        logger.warn(`[SocketAuthority] Socket ${socket.id} disconnect, no client (Reason: ${reason})`)
      } else if (!client.user) {
        logger.info(`[SocketAuthority] Unauth socket ${socket.id} disconnected (Reason: ${reason})`)
        this.clients.delete(socket.id)
      } else {
        logger.debug('[SocketAuthority] User Offline ' + client.user.username)
        this.adminEmitter('user_offline', this.publicUser(client.user))
        const disconnectTime = Date.now() - client.connected_at
        logger.info(`[SocketAuthority] Socket ${socket.id} disconnected from client "${client.user.username}" after ${disconnectTime}ms (Reason: ${reason})`)
        // Legacy `cancelSocketCoverSearches`: searches are not tracked per socket and run until they time out.
        logger.debug(`[SocketAuthority] Socket ${socket.id} disconnected, any active searches will timeout`)
        this.clients.delete(socket.id)
      }
    })

    socket.on('message_all_users', (payload: { message?: unknown } | null | undefined) => {
      const user = this.clients.get(socket.id)?.user
      if (user && isAdminOrUp(user)) {
        // Security (availability) fix: legacy reads `payload.message` unchecked and a missing payload crashes the process; nothing is sent (porting/realtime.md).
        if (payload == null) return
        this.emitter('admin_message', payload.message || '')
      } else {
        logger.error('[SocketAuthority] Non-admin user sent the message_all_users event')
      }
    })
    socket.on('ping', () => {
      const user = this.clients.get(socket.id)?.user
      logger.debug(`[SocketAuthority] Received ping from socket ${user?.username || 'No User'}`)
      socket.emit('pong')
    })
  }

  /** Legacy `authenticateSocket`: the `auth` event carries the token; `init` answers, `auth_failed` on a bad one. */
  private async authenticateSocket(socket: Socket, token: unknown): Promise<void> {
    const result = await this.ctx.tokens.verifySocketToken(token)
    if ('message' in result) {
      socket.emit('auth_failed', { message: result.message })
      return
    }
    // Again: a change during the check above found no user on this socket to change.
    const user = this.readUser(result.user.id)
    if (!user?.isActive) {
      socket.emit('auth_failed', { message: 'Invalid user' })
      return
    }
    const client = this.clients.get(socket.id)
    if (!client) {
      logger.error(`[SocketAuthority] Socket for user ${user.username} has no client`)
      return
    }
    if (client.user !== undefined) {
      if (client.user.id === user.id) logger.info(`[SocketAuthority] Authenticating socket already associated to user "${client.user.username}"`)
      else logger.warn(`[SocketAuthority] Authenticating socket to user "${user.username}", but is already associated with a different user "${client.user.username}"`)
    } else {
      logger.debug(`[SocketAuthority] Authenticating socket to user "${user.username}"`)
    }

    client.user = user
    this.adminEmitter('user_online', this.publicUser(user))

    // Legacy sets lastSeen on the user it keeps for the socket, so later `user_offline` and `usersOnline` show it.
    user.lastSeen = new Date()
    await this.ctx.users.touchLastSeen(user.id, user.lastSeen)

    const initialPayload: { userId: string; username: string | null; usersOnline?: unknown[] } = { userId: user.id, username: user.username }
    if (isAdminOrUp(user)) initialPayload.usersOnline = this.getUsersOnline()
    client.socket.emit('init', initialPayload)
  }

  private async handleCoverSearch(socket: Socket, rawPayload: unknown): Promise<void> {
    const payload = (rawPayload && typeof rawPayload === 'object' ? rawPayload : {}) as Record<string, any>
    const client = this.clients.get(socket.id)
    if (!client?.user) {
      logger.error('[SocketAuthority] Unauthorized cover search request')
      socket.emit('cover_search_error', { requestId: payload.requestId, error: 'Unauthorized' })
      return
    }
    const { requestId, title, author, provider, podcast } = payload
    if (!requestId || !title) {
      logger.error('[SocketAuthority] Invalid cover search request')
      socket.emit('cover_search_error', { requestId, error: 'Invalid request parameters' })
      return
    }
    logger.info(`[SocketAuthority] User ${client.user.username} initiated cover search ${requestId}`)

    const onResult = (result: { provider: string; covers: string[]; total: number }) =>
      socket.emit('cover_search_result', { requestId, provider: result.provider, covers: result.covers, total: result.total })
    const onComplete = () => {
      logger.info(`[SocketAuthority] Cover search ${requestId} completed`)
      socket.emit('cover_search_complete', { requestId })
    }
    const onError = (provider: string, errorMessage: string) => socket.emit('cover_search_provider_error', { requestId, provider, error: errorMessage })

    this.coverSearch.startSearch(requestId, { title, author, provider, podcast }, onResult, onComplete, onError).catch((error) => {
      logger.error(`[SocketAuthority] Cover search ${requestId} failed:`, error)
      socket.emit('cover_search_error', { requestId, error: error.message })
    })
  }

  private handleCancelCoverSearch(socket: Socket, requestId: string): void {
    const client = this.clients.get(socket.id)
    if (!client?.user) {
      logger.error('[SocketAuthority] Unauthorized cancel cover search request')
      return
    }
    logger.info(`[SocketAuthority] User ${client.user.username} cancelled cover search ${requestId}`)
    if (this.coverSearch.cancelSearch(requestId)) socket.emit('cover_search_cancelled', { requestId })
  }
}
