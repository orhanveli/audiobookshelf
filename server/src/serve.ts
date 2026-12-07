import { chmodSync } from 'node:fs'
import type { AppConfig } from './config'

/**
 * Listen like legacy Server.js: on `HOST=unix/<path>` use that unix socket and make it world read/writable
 * (chmod 666, so a reverse proxy running as another user can connect), otherwise TCP on PORT/HOST.
 * The socket file is created by Bun and removed again by `server.stop()`.
 */
export function startServer(fetch: (request: Request, server: Bun.Server<undefined>) => Response | Promise<Response>, config: AppConfig): Bun.Server<undefined> {
  if (config.unixSocketPath) {
    const server = Bun.serve({ unix: config.unixSocketPath, fetch })
    chmodSync(config.unixSocketPath, 0o666)
    return server
  }
  return Bun.serve({ port: config.port, hostname: config.host, fetch })
}
