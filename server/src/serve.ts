import { chmodSync } from 'node:fs'
import { isIPv6 } from 'node:net'
import type { AppConfig } from './config'

/**
 * Listen like legacy Server.js: on `HOST=unix/<path>` use that unix socket and make it world read/writable
 * (chmod 666, so a reverse proxy running as another user can connect), otherwise TCP on PORT/HOST.
 * The socket file is created by Bun and removed again by `server.stop()`.
 */
export function startServer(handler: (request: Request, server: Bun.Server<undefined>) => Response | Promise<Response>, config: AppConfig): Bun.Server<undefined> {
  const fetch = (request: Request, server: Bun.Server<undefined>) => {
    // An upload over a slow link is quiet for longer than Bun's 10 s idle timeout; Node (legacy) has none. Streamed responses lift it themselves (`disableIdleTimeout`).
    if ((request.headers.get('content-type') ?? '').toLowerCase().startsWith('multipart/form-data')) server.timeout(request, 0)
    return handler(request, server)
  }
  // Legacy has no body size limit (uploads are bounded by disk, bodies are streamed to temp files); Bun's default is 128 MB.
  const maxRequestBodySize = Number.MAX_SAFE_INTEGER
  if (config.unixSocketPath) {
    const server = Bun.serve({ unix: config.unixSocketPath, fetch, maxRequestBodySize })
    chmodSync(config.unixSocketPath, 0o666)
    return server
  }
  return Bun.serve({ port: config.port, hostname: config.host, fetch, maxRequestBodySize })
}

/** The three forms of legacy Server.js's listen log line (the contract harness waits for the `HOST=127.0.0.1` one). `port` is the bound port. */
export function listeningMessage(config: AppConfig, port: number): string {
  if (config.unixSocketPath) return `Listening on unix socket ${config.unixSocketPath}`
  if (config.host) return `Listening on http://${isIPv6(config.host) ? `[${config.host}]` : config.host}:${port}`
  return `Listening on port :${port}`
}
