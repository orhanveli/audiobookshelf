// Run as a child process by `composition.test.ts`: `bun start-nothing.ts <config dir>`. Builds deps (no `opts.ports`), serves them as
// `index.ts` does but without `startBackground`, tries a socket connect, closes everything and prints one `RESULT <json>` line. It
// never calls `process.exit`: the process must end by itself, so a handle `buildDeps` left open keeps it alive.
import { join } from 'node:path'
import { io } from 'socket.io-client'
import { createApp } from '../../src/app'
import { assertCoreServices, buildDeps } from '../../src/composition'
import { loadConfig } from '../../src/config'
import { FfmpegRunner } from '../../src/media/ffmpeg'
import { socketAwareFetch, startServer } from '../../src/serve'

const dir = process.argv[2]!
const config = loadConfig({ CONFIG_PATH: dir, METADATA_PATH: join(dir, 'metadata'), CLIENT_DIST_PATH: join(dir, 'no-client'), SQLITE_CUSTOM_LIB_PATH: process.env.SQLITE_CUSTOM_LIB_PATH, PORT: '0', HOST: '127.0.0.1' })
const deps = await buildDeps(config)
assertCoreServices(deps.background)
const sockets = deps.background.sockets
const server = startServer(socketAwareFetch(sockets, createApp(deps)), config, sockets.serveOptions())
const client = io(`http://127.0.0.1:${server.port}`, { path: '/socket.io/', transports: ['websocket'], forceNew: true, reconnection: false })
const connected = await new Promise<boolean>((resolve) => {
  const timer = setTimeout(() => resolve(false), 500)
  client.once('connect', () => (clearTimeout(timer), resolve(true)))
})
client.disconnect()
await server.stop(true)
await sockets.stop()
deps.shares.close()
deps.sqlite.close()
console.log(`RESULT ${JSON.stringify({ connected, media: deps.media instanceof FfmpegRunner })}`)
