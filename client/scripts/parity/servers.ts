import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'
import { startServers } from '../../../contract/src/servers.ts'

const path = (rel: string) => fileURLToPath(new URL(rel, import.meta.url))
const CLIENT_DIR = path('../..')

/** What has to exist before the legacy server can serve its own client, with the command that builds it. */
const PREREQUISITES = [
  { file: path('../../../legacy/client/dist/index.html'), build: 'cd legacy/client && npm ci && npm run generate' },
  { file: path('../../../legacy/dist-server/index.js'), build: 'cd legacy && npm ci && npm run build:server' }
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

/**
 * The legacy server on the contract fixture (serving the legacy client) and this client's production build under `vite
 * preview`, proxying the API to that same legacy server, so both apps show the same data. Both use the default base path.
 */
export async function startParityServers(): Promise<{ legacyOrigin: string; clientOrigin: string; basePath: string; stop(): Promise<void> }> {
  const missing = PREREQUISITES.filter((p) => !existsSync(p.file))
  if (missing.length) throw new Error(`Missing legacy build output. Run from the repo root:\n${missing.map((m) => `  ${m.build}   (for ${m.file})`).join('\n')}`)
  if (!process.env.FFMPEG_PATH || !process.env.FFPROBE_PATH) throw new Error('Set FFMPEG_PATH and FFPROBE_PATH (absolute paths): legacy refuses to start without them.')

  const { legacy, stop: stopLegacy } = await startServers({ only: 'legacy', area: 'parity' })
  const legacyUrl = new URL(legacy.baseUrl)
  const legacyOrigin = legacyUrl.origin
  const basePath = legacyUrl.pathname.replace(/\/$/, '')
  const env = { ...process.env, ABS_SERVER_URL: legacyOrigin, ROUTER_BASE_PATH: basePath }
  try {
    await run(['bun', '--bun', 'x', 'vite', 'build'], env)
    const port = await freePort()
    const preview = spawn('bun', ['--bun', 'x', 'vite', 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { cwd: CLIENT_DIR, env, stdio: 'inherit' })
    const clientOrigin = `http://127.0.0.1:${port}`
    const stop = async () => {
      preview.kill('SIGTERM')
      await stopLegacy()
    }
    try {
      await waitForHttp(`${clientOrigin}${basePath}/`, 30_000)
    } catch (err) {
      await stop()
      throw err
    }
    return { legacyOrigin, clientOrigin, basePath, stop }
  } catch (err) {
    await stopLegacy()
    throw err
  }
}
