import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'
import { BASE_PATH, startServers } from '../../../contract/src/servers.ts'

const path = (rel: string) => fileURLToPath(new URL(rel, import.meta.url))
const CLIENT_DIR = path('../..')
/** Where `vite build` puts the client, which is what the Bun server serves with `server: 'next'`. */
export const CLIENT_DIST = path('../../dist')
/** Loaded into the Bun server: recorded provider answers, and nothing else leaves the machine. */
export const NO_NETWORK = path('../../e2e/no-network.ts')

/** What has to exist before the legacy server can serve its own client, with the command that builds it. */
const PREREQUISITES = [
  { file: path('../../../legacy/client/dist/index.html'), build: 'scripts/fetch-legacy.sh && cd legacy/client && npm ci && npm run generate' },
  { file: path('../../../legacy/dist-server/index.js'), build: 'scripts/fetch-legacy.sh && cd legacy && npm ci && npm run build:server' }
]

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number }
      s.close(() => resolve(port))
    })
  })
}

function run(cmd: string[], env: Record<string, string | undefined>): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd[0], cmd.slice(1), { cwd: CLIENT_DIR, env, stdio: 'inherit' })
    child.once('error', reject)
    child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd.join(' ')} exited with ${code}`))))
  })
}

async function waitForHttp(url: string, timeoutMs: number): Promise<void> {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    if (
      await fetch(url).then(
        (r) => r.ok,
        () => false
      )
    )
      return
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`${url} did not answer within ${timeoutMs}ms`)
}

export type ParityServer = 'legacy' | 'next'

/** The server under test, from `E2E_SERVER` (default `next`). */
export function parityServer(): ParityServer {
  const server = process.env.E2E_SERVER || 'next'
  if (server !== 'legacy' && server !== 'next') throw new Error(`E2E_SERVER must be legacy or next, not ${server}`)
  return server
}

export interface ParityServers {
  /** The legacy app on the legacy server. */
  legacyOrigin: string
  /** This client. */
  clientOrigin: string
  /** The server behind this client: `clientOrigin` itself with `next`, `legacyOrigin` with `legacy`. */
  apiOrigin: string
  basePath: string
  stop(): Promise<void>
}

/**
 * Both apps on the contract fixture, under the default base path. The legacy server always serves the legacy app.
 * `next`: the Bun server serves this client's production build and the API on one origin, on its own copy of the data.
 * `legacy`: this client runs under `vite preview`, which proxies the API to that same legacy server.
 */
export async function startParityServers({ server }: { server: ParityServer }): Promise<ParityServers> {
  const missing = PREREQUISITES.filter((p) => !existsSync(p.file))
  if (missing.length) throw new Error(`Missing legacy build output. Run from the repo root:\n${missing.map((m) => `  ${m.build}   (for ${m.file})`).join('\n')}`)
  if (!process.env.FFMPEG_PATH || !process.env.FFPROBE_PATH) throw new Error('Set FFMPEG_PATH and FFPROBE_PATH (absolute paths): legacy refuses to start without them.')

  // Before the servers start: the Bun server looks for the build once, at its start.
  await run(['bun', '--bun', 'x', 'vite', 'build'], { ...process.env, ROUTER_BASE_PATH: BASE_PATH })
  if (server === 'next') {
    const { legacy, next, stop } = await startServers({ area: 'parity', clientDist: CLIENT_DIST, preload: NO_NETWORK })
    const nextOrigin = new URL(next.baseUrl).origin
    return { legacyOrigin: new URL(legacy.baseUrl).origin, clientOrigin: nextOrigin, apiOrigin: nextOrigin, basePath: BASE_PATH, stop }
  }

  const { legacy, stop: stopLegacy } = await startServers({ only: 'legacy', area: 'parity' })
  const legacyOrigin = new URL(legacy.baseUrl).origin
  try {
    const port = await freePort()
    const env = { ...process.env, ABS_SERVER_URL: legacyOrigin, ROUTER_BASE_PATH: BASE_PATH }
    const preview = spawn('bun', ['--bun', 'x', 'vite', 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { cwd: CLIENT_DIR, env, stdio: 'inherit' })
    const clientOrigin = `http://127.0.0.1:${port}`
    const stop = async () => {
      preview.kill('SIGTERM')
      await stopLegacy()
    }
    try {
      await waitForHttp(`${clientOrigin}${BASE_PATH}/`, 30_000)
    } catch (err) {
      await stop()
      throw err
    }
    return { legacyOrigin, clientOrigin, apiOrigin: legacyOrigin, basePath: BASE_PATH, stop }
  } catch (err) {
    await stopLegacy()
    throw err
  }
}
