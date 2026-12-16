import { createApp } from './app'
import { startBackground, stopBackground } from './background'
import { buildDeps } from './composition'
import { ConfigError, loadConfig } from './config'
import { SchemaVersionError } from './db/schema-version'
import { LogLevel, logger } from './lib/logger'
import type { SocketService } from './realtime/socket-service'
import { listeningMessage, startServer } from './serve'
import { createShutdown, installProcessHandlers } from './shutdown'
import { SERVER_VERSION } from './version'

// Longest we wait for in-flight requests to finish before giving up and exiting 1.
const SHUTDOWN_TIMEOUT_MS = 10_000

async function main() {
  const config = loadConfig(process.env)
  // Until the settings are loaded (buildDeps takes over): legacy's default, trace in development, info in production.
  logger.useLevel(() => (config.isDev ? LogLevel.TRACE : LogLevel.INFO))
  logger.info(`[Server] Init v${SERVER_VERSION}`)

  // Legacy installs its signal and fatal handlers first in start() (Server.js:258), so init errors are covered too.
  // stop() closes whatever exists by then.
  let server: ReturnType<typeof startServer> | undefined
  let deps: Awaited<ReturnType<typeof buildDeps>> | undefined
  const shutdown = createShutdown({
    stop: async () => {
      // Background first (watcher and sockets close before HTTP, as legacy `Server.stop`); services never started stop at once.
      if (deps) await stopBackground(deps.background)
      await server?.stop()
      deps?.shares.close()
      deps?.sqlite.close()
    },
    exit: (code) => process.exit(code),
    log: (message) => logger.info(message),
    logError: (message) => logger.error(message),
    timeoutMs: SHUTDOWN_TIMEOUT_MS
  })
  installProcessHandlers(process, { shutdown, log: (...args) => logger.fatal(...args), exit: (code) => process.exit(code) })

  deps = await buildDeps(config)
  await startBackground(deps.background, 'beforeListen')
  const app = createApp(deps)
  logger.info(`[Server] Serving from base path "${config.routerBasePath || '/'}"`)

  // The `sockets` slot is always SH2's `SocketService` (no area replaces it). Socket.IO requests go to its engines, the rest to Hono.
  const sockets = deps.background.sockets as SocketService
  server = startServer((request, bunServer) => sockets.handleRequest(request, bunServer) ?? app.fetch(request, { server: bunServer }), config, sockets.serveOptions())
  logger.info(listeningMessage(config, server.port ?? config.port))
  // Legacy `SocketAuthority.initialize` right after `listen()`. `SocketService.start()` binds synchronously, so in the same tick as
  // `Bun.serve`: no Socket.IO request is served before its engines are bound.
  await startBackground(deps.background, 'afterListen')
}

main().catch((error) => {
  // Config and schema-version errors carry an actionable message; anything else keeps its stack.
  logger.fatal(...(error instanceof ConfigError || error instanceof SchemaVersionError ? [`[Server] ${error.message}`] : [error]))
  process.exit(1)
})
