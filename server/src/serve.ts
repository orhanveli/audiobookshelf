import { chmodSync } from 'node:fs'
import { isIPv6 } from 'node:net'
import type { AppConfig } from './config'

/**
 * Listen like legacy Server.js: on `HOST=unix/<path>` use that unix socket and make it world read/writable
 * (chmod 666, so a reverse proxy running as another user can connect), otherwise TCP on PORT/HOST.
 * The socket file is created by Bun and removed again by `server.stop()`.
 */
export function startServer(handler: (request: Request, server: Bun.Server<undefined>) => Response | Promise<Response>, config: AppConfig): Bun.Server<undefined> {
  // Legacy has no body size limit for uploads (bounded by disk, streamed to temp files); Bun's default is 128 MB. Every other body
  // reader enforces its own cap while streaming (`parseBody`). The idle timeout stays on until an authorised upload or a file
  // response lifts it itself (`receiveUpload`, `disableIdleTimeout`), so an anonymous request can't hold a socket open.
  const maxRequestBodySize = Number.MAX_SAFE_INTEGER
  if (config.unixSocketPath) {
    const server = Bun.serve({ unix: config.unixSocketPath, fetch: handler, maxRequestBodySize })
    chmodSync(config.unixSocketPath, 0o666)
    return server
  }
  return Bun.serve({ port: config.port, hostname: config.host, fetch: handler, maxRequestBodySize })
}

/** The three forms of legacy Server.js's listen log line (the contract harness waits for the `HOST=127.0.0.1` one). `port` is the bound port. */
export function listeningMessage(config: AppConfig, port: number): string {
  if (config.unixSocketPath) return `Listening on unix socket ${config.unixSocketPath}`
  if (config.host) return `Listening on http://${isIPv6(config.host) ? `[${config.host}]` : config.host}:${port}`
  return `Listening on port :${port}`
}
