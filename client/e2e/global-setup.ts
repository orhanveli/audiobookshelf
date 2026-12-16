import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

/**
 * Starts the legacy server on the contract fixture and this client's build under `vite preview` (Task 3's
 * startParityServers, in a Bun child) and hands the origins to the specs through env. Returns the teardown.
 */
export default async function globalSetup(): Promise<() => Promise<void>> {
  const child = spawn('bun', [fileURLToPath(new URL('./start-servers.ts', import.meta.url))], { stdio: ['pipe', 'pipe', 'inherit'] })
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
  const servers = await new Promise<{ legacyOrigin: string; clientOrigin: string; basePath: string }>((resolve, reject) => {
    let out = ''
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString()
      const line = out.split('\n').find((l) => l.startsWith('E2E_SERVERS '))
      if (line) resolve(JSON.parse(line.slice('E2E_SERVERS '.length)))
    })
    child.once('exit', (code) => reject(new Error(`start-servers.ts exited with ${code} before printing the origins:\n${out}`)))
  })
  // The build and preview logs are noise from here on.
  child.stdout.resume()
  process.env.E2E_LEGACY_ORIGIN = servers.legacyOrigin
  process.env.E2E_CLIENT_ORIGIN = servers.clientOrigin
  process.env.E2E_BASE_PATH = servers.basePath
  return async () => {
    child.stdin.end()
    await exited
  }
}
