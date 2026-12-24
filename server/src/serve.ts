import { chmodSync } from 'node:fs'
import { isIPv6 } from 'node:net'
import type { AppConfig } from './config'
import { trackWork, workingRequests } from './http/working-requests'
import type { SocketService } from './realtime/socket-service'

/**
 * Listen like legacy Server.js: on `HOST=unix/<path>` use that unix socket and make it world read/writable
 * (chmod 666, so a reverse proxy running as another user can connect), otherwise TCP on PORT/HOST.
 * The socket file is created by Bun and removed again by `server.stop()`. `socket` is `SocketService.serveOptions()` (the
 * Socket.IO WebSocket handler and Engine.IO's idle timeout).
 */
export function startServer(handler: (request: Request, server: Bun.Server<undefined>) => Response | Promise<Response>, config: AppConfig, socket?: { websocket: Bun.WebSocketHandler<unknown>; idleTimeout: number }): Bun.Server<undefined> {
  // Legacy has no body size limit for uploads (bounded by disk, streamed to temp files); Bun's default is 128 MB. Every other body
  // reader enforces its own cap while streaming (`parseBody`). The idle timeout stays on until an authorised upload or a file
  // response lifts it itself (`receiveUpload`, `disableIdleTimeout`), so an anonymous request can't hold a socket open.
  const maxRequestBodySize = Number.MAX_SAFE_INTEGER
  // Bun's types reject an optional `websocket` and `idleTimeout` with `unix`, but Bun applies both there too (Engine.IO
  // long-polls outlast the 10 s default idle timeout).
  type Options = Bun.Serve.Options<unknown>
  if (config.unixSocketPath) {
    const server = Bun.serve({ unix: config.unixSocketPath, fetch: handler, maxRequestBodySize, ...socket } as Options)
    chmodSync(config.unixSocketPath, 0o666)
    return server
  }
  return Bun.serve({ port: config.port, hostname: config.host, fetch: handler, maxRequestBodySize, ...socket } as Options)
}

/** How long a client may take at a stop to read its answer or to send its request. The background services take up to 5 s of the shutdown's 10 (`SHUTDOWN_TIMEOUT_MS`). */
const HTTP_STOP_MS = 2000
const STOP_CHECK_MS = 50

/**
 * Accepts nothing more and waits for the open requests. A handler that is working is waited for, also when its client has gone;
 * the caller limits that (`createShutdown`). Once none is working, the clients get `graceMs`, then their connections are cut off.
 */
export async function stopServer(server: Bun.Server<undefined>, graceMs = HTTP_STOP_MS): Promise<void> {
  const working = workingRequests(server)
  let closed = false
  void server.stop().then(() => (closed = true))
  for (let left = graceMs; working.size || (!closed && left > 0); ) {
    await Bun.sleep(STOP_CHECK_MS)
    left = working.size ? graceMs : left - STOP_CHECK_MS
  }
  if (!closed) await server.stop(true)
}

/** The production `fetch`: Socket.IO requests (both mount paths) go to the socket engines, everything else to Hono. */
export function socketAwareFetch(sockets: SocketService, app: { fetch: (request: Request, env: { server: Bun.Server<undefined> }) => Response | Promise<Response> }) {
  return (request: Request, server: Bun.Server<undefined>) => sockets.handleRequest(request, server) ?? trackWork(server, request, () => app.fetch(request, { server }))
}

/** The three forms of legacy Server.js's listen log line (the contract harness waits for the `HOST=127.0.0.1` one). `port` is the bound port. */
export function listeningMessage(config: AppConfig, port: number): string {
  if (config.unixSocketPath) return `Listening on unix socket ${config.unixSocketPath}`
  if (config.host) return `Listening on http://${isIPv6(config.host) ? `[${config.host}]` : config.host}:${port}`
  return `Listening on port :${port}`
}
