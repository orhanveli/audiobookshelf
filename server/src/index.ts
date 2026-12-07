import { createApp } from './app'
import { buildDeps } from './composition'
import { ConfigError, loadConfig } from './config'
import { SchemaVersionError } from './db/schema-version'
import { startServer } from './serve'
import { createShutdown, installProcessHandlers } from './shutdown'
import { SERVER_VERSION } from './version'

// Longest we wait for in-flight requests to finish before giving up and exiting 1.
const SHUTDOWN_TIMEOUT_MS = 10_000

async function main() {
  const config = loadConfig(process.env)
  console.log(`[Server] Init v${SERVER_VERSION}`)
  const deps = await buildDeps(config)
  const app = createApp(deps)
  console.log(`[Server] Serving from base path "${config.routerBasePath || '/'}"`)

  const server = startServer(app.fetch, config)
  console.log(config.unixSocketPath ? `Listening on unix socket ${config.unixSocketPath}` : `Listening on http://${server.hostname}:${server.port}`)

  const shutdown = createShutdown({
    stop: async () => {
      await server.stop()
      deps.sqlite.close()
    },
    exit: (code) => process.exit(code),
    log: (message) => console.log(message),
    timeoutMs: SHUTDOWN_TIMEOUT_MS
  })
  installProcessHandlers(process, { shutdown, log: (message) => console.error(message), exit: (code) => process.exit(code) })
}

main().catch((error) => {
  // Config and schema-version errors carry an actionable message; anything else keeps its stack.
  console.error(error instanceof ConfigError || error instanceof SchemaVersionError ? `[Server] ${error.message}` : error)
  process.exit(1)
})
