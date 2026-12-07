import { createApp } from './app'
import { buildDeps } from './composition'
import { ConfigError, loadConfig } from './config'
import { SchemaVersionError } from './db/schema-version'
import { SERVER_VERSION } from './version'

async function main() {
  const config = loadConfig(process.env)
  console.log(`[Server] Init v${SERVER_VERSION}`)
  const deps = await buildDeps(config)
  const app = createApp(deps)
  console.log(`[Server] Serving from base path "${config.routerBasePath || '/'}"`)

  const server = Bun.serve({ port: config.port, hostname: config.host, fetch: app.fetch })
  console.log(`Listening on http://${server.hostname}:${server.port}`)

  let stopping = false
  const shutdown = async (signal: string) => {
    if (stopping) return
    stopping = true
    console.log(`${signal} received. Shutting down...`)
    await server.stop()
    deps.sqlite.close()
    console.log('Server stopped. Exiting.')
    process.exit(0)
  }
  process.on('SIGINT', () => void shutdown('SIGINT'))
  process.on('SIGTERM', () => void shutdown('SIGTERM'))
}

main().catch((error) => {
  // Config and schema-version errors carry an actionable message; anything else keeps its stack.
  console.error(error instanceof ConfigError || error instanceof SchemaVersionError ? `[Server] ${error.message}` : error)
  process.exit(1)
})
