import { afterEach } from 'bun:test'
import { io, type Socket as ClientSocket } from 'socket.io-client'
import type { AppDeps } from '../../src/deps'
import type { PortContext } from '../../src/ports/context'
import { SocketService } from '../../src/realtime/socket-service'
import { makeApp } from '../auth/helpers'
import { recordingPorts } from '../helpers/recording-ports'

export type { ClientSocket }

const running: Array<() => Promise<void>> = []

/** Stops every server and client the test started; call once per file, after `useTempDir()` (the DB closes after this). */
export function useSocketCleanup() {
  afterEach(async () => {
    while (running.length) await running.pop()!()
  })
}

/**
 * A `SocketService` on a copy of the fixture DB behind a real `Bun.serve` on a free port, as the brief's test setup.
 * `overrideDeps` changes what `ctx.deps()` answers (fake finders).
 */
export async function startSockets(opts: { env?: Record<string, string>; overrideDeps?: (deps: AppDeps) => AppDeps } = {}) {
  const { ports, calls } = recordingPorts()
  const { deps } = await makeApp({ env: opts.env, ports })
  const composed = opts.overrideDeps ? opts.overrideDeps(deps) : deps
  const ctx: PortContext = { ...deps, ports: () => ports, deps: () => composed }
  const sockets = new SocketService(ctx)
  await sockets.start()
  const server = Bun.serve({ port: 0, fetch: (r, s) => sockets.handleRequest(r, s) ?? new Response('no', { status: 404 }), ...sockets.serveOptions() })
  const clients: ClientSocket[] = []
  let stopped = false
  const stop = async () => {
    if (stopped) return
    stopped = true
    await sockets.stop()
  }
  running.push(async () => {
    for (const c of clients) c.disconnect()
    await stop()
    await server.stop(true)
  })

  const connect = (path = '/socket.io/', transports: Array<'polling' | 'websocket'> = ['websocket']) => {
    const socket = io(`http://localhost:${server.port}`, { path, transports, forceNew: true, reconnection: false })
    clients.push(socket)
    return socket
  }
  const connected = async (path?: string, transports?: Array<'polling' | 'websocket'>) => {
    const socket = connect(path, transports)
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve)
      socket.once('connect_error', reject)
    })
    return socket
  }
  const token = async (username: string) => deps.tokens.generateAccessToken((await deps.users.getByUsername(username))!)
  /** A connected socket authed as `username`, with the `init` payload it got. */
  const authed = async (username: string, path?: string, transports?: Array<'polling' | 'websocket'>) => {
    const socket = await connected(path, transports)
    const init = nextEvent<Record<string, unknown>>(socket, 'init')
    socket.emit('auth', await token(username))
    return { socket, init: await init }
  }
  return { deps, ctx, ports, calls, sockets, server, connect, connected, token, authed, stop }
}

export function nextEvent<T = unknown>(socket: ClientSocket, event: string, ms = 3000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no ${event} within ${ms}ms`)), ms)
    socket.once(event, (data: T) => {
      clearTimeout(timer)
      resolve(data)
    })
  })
}

/** Every event the socket receives from now on, in order. */
export function record(socket: ClientSocket): Array<[string, ...unknown[]]> {
  const seen: Array<[string, ...unknown[]]> = []
  socket.onAny((event: string, ...args: unknown[]) => {
    if (event !== 'pong') seen.push([event, ...args])
  })
  return seen
}

/** `ping` → `pong`: the server has run every handler for what this socket sent before, and anything it emitted to this socket before has arrived. */
export async function roundTrip(socket: ClientSocket): Promise<void> {
  const pong = nextEvent(socket, 'pong')
  socket.emit('ping')
  await pong
}

/** JSON as the client sees it (Dates become their JSON, undefined keys disappear). */
export const wire = <T>(value: T): T => JSON.parse(JSON.stringify(value))
