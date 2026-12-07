import { Database } from 'bun:sqlite'
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { FIXTURE_BUILD_ROOTS } from '../fixtures/users'

export const BASE_PATH = '/audiobookshelf'
const REPO_ROOT = path.resolve(import.meta.dir, '../..')
const FIXTURES = path.join(REPO_ROOT, 'contract/fixtures')
const LEGACY_ENTRY = path.join(REPO_ROOT, 'legacy/dist-server/index.js')
const NEXT_ENTRY = path.join(REPO_ROOT, 'server/src/index.ts')

export interface ServerHandle {
  name: 'legacy' | 'next'
  /** Origin plus base path, e.g. http://127.0.0.1:41234/audiobookshelf */
  baseUrl: string
  /** Temp config dir holding this server's own copy of absdatabase.sqlite. */
  configDir: string
  metadataDir: string
  logFile: string
}

export interface StartOpts {
  /** Prefix for the temp dir names. */
  area?: string
  /** Start only one server (the other entry may not exist yet). */
  only?: 'legacy' | 'next'
}

/** The server's own temp roots mapped to placeholders; see `normalizeCaptured` and contract/README.md. */
export function rootPlaceholders(s: Pick<ServerHandle, 'configDir' | 'metadataDir'>): Record<string, string> {
  return { [s.configDir]: '<CONFIG>', [s.metadataDir]: '<METADATA>' }
}

/**
 * Replace every recorded build root with its real temp path in every text value of every table.
 * Columns are discovered, not hardcoded; typeof() skips non-text values. instr() (not LIKE) so `_`/`%` in paths aren't
 * wildcards and matching is case-sensitive. Two passes through unique tokens, longest root first: a root that is a
 * prefix of another can't clip it, and a new path containing another old root isn't rewritten twice.
 */
export function rewriteBuildRoots(dbFile: string, replacements: Record<string, string>) {
  const roots = Object.entries(replacements)
    .sort((x, y) => y[0].length - x[0].length)
    .map(([from, to], i) => ({ from, to, token: `\u0001root${i}\u0001` }))
  const db = new Database(dbFile)
  try {
    const tables = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()
    db.transaction(() => {
      for (const { name: t } of tables) {
        const cols = db.query<{ name: string }, [string]>('SELECT name FROM pragma_table_info(?)').all(t)
        for (const { name: c } of cols) {
          for (const [a, b] of [['from', 'token'], ['token', 'to']] as const) {
            for (const r of roots) {
              db.query(`UPDATE "${t}" SET "${c}" = REPLACE("${c}", ?1, ?2) WHERE typeof("${c}") = 'text' AND instr("${c}", ?1) > 0`).run(r[a], r[b])
            }
          }
        }
      }
    })()
  } finally {
    db.close()
  }
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number }
      s.close(() => resolve(port))
    })
  })
}

type Child = ReturnType<typeof Bun.spawn>

async function waitHealthy(url: string, child: Child, name: string, logFile: string) {
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`${name} exited with code ${child.exitCode} before /healthcheck. Log tail:\n${tail(logFile)}`)
    try {
      if ((await fetch(`${url}/healthcheck`)).status === 200) return
    } catch {
      // not listening yet
    }
    await Bun.sleep(150)
  }
  throw new Error(`${name} not healthy after 60s. Log tail:\n${tail(logFile)}`)
}

function tail(file: string, lines = 30) {
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').slice(-lines).join('\n') : '(no log)'
}

async function stopChild(child: Child) {
  if (child.exitCode !== null) return
  // Legacy only shuts down gracefully on SIGINT; the new server must too.
  child.kill('SIGINT')
  const killer = setTimeout(() => child.kill('SIGKILL'), 5000)
  await child.exited
  clearTimeout(killer)
}

export async function startServers(opts: StartOpts & { only: 'legacy' }): Promise<{ legacy: ServerHandle; stop(): Promise<void> }>
export async function startServers(opts?: StartOpts & { only?: undefined }): Promise<{ legacy: ServerHandle; next: ServerHandle; stop(): Promise<void> }>
export async function startServers(opts: StartOpts = {}): Promise<any> {
  const names = opts.only ? [opts.only] : (['legacy', 'next'] as const)
  if (names.includes('legacy') && !existsSync(LEGACY_ENTRY)) {
    throw new Error(`${LEGACY_ENTRY} is missing. Build it first: cd legacy && npm ci && npm run build:server`)
  }
  if (names.includes('legacy') && !(process.env.FFMPEG_PATH && process.env.FFPROBE_PATH)) {
    throw new Error('Set FFMPEG_PATH and FFPROBE_PATH (absolute paths): legacy refuses to start without them.')
  }
  if (names.includes('next') && !existsSync(NEXT_ENTRY)) throw new Error(`${NEXT_ENTRY} does not exist yet (Task 7). Use { only: 'legacy' } until then.`)

  const tmpRoot = realpathSync(mkdtempSync(path.join(tmpdir(), `abs-contract-${opts.area ?? 'run'}-`)))
  const children: Child[] = []
  let stopped = false
  const stop = async () => {
    if (stopped) return
    stopped = true
    await Promise.all(children.map(stopChild))
    rmSync(tmpRoot, { recursive: true, force: true })
  }
  // Ctrl-C / termination: kill children synchronously enough, remove temp dirs.
  const onSignal = () => void stop().finally(() => process.exit(130))
  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)
  const onExit = () => {
    for (const c of children) c.kill('SIGKILL')
    rmSync(tmpRoot, { recursive: true, force: true })
  }
  process.once('exit', onExit)
  const wrappedStop = async () => {
    process.off('SIGINT', onSignal)
    process.off('SIGTERM', onSignal)
    await stop()
    process.off('exit', onExit)
  }

  try {
    // One shared, read-only media copy; both servers must see byte-identical path strings (realpath: legacy scans with it).
    const mediaDir = path.join(tmpRoot, 'media')
    cpSync(path.join(FIXTURES, 'media'), mediaDir, { recursive: true })
    const handles: Record<string, ServerHandle> = {}

    for (const name of names) {
      const dir = path.join(tmpRoot, name)
      const configDir = path.join(dir, 'config')
      const metadataDir = path.join(dir, 'metadata')
      cpSync(path.join(FIXTURES, 'data/config'), configDir, { recursive: true })
      cpSync(path.join(FIXTURES, 'data/metadata'), metadataDir, { recursive: true })
      rewriteBuildRoots(path.join(configDir, 'absdatabase.sqlite'), {
        [FIXTURE_BUILD_ROOTS.media]: mediaDir,
        [FIXTURE_BUILD_ROOTS.config]: configDir,
        [FIXTURE_BUILD_ROOTS.metadata]: metadataDir
      })

      const port = await freePort()
      const logFile = path.join(dir, 'server.log')
      const env: Record<string, string> = {
        ...(process.env as Record<string, string>),
        NODE_ENV: 'production',
        SKIP_BINARIES_CHECK: '1',
        PORT: String(port),
        HOST: '127.0.0.1',
        CONFIG_PATH: configDir,
        METADATA_PATH: metadataDir,
        ROUTER_BASE_PATH: BASE_PATH
      }
      const cmd = name === 'legacy' ? ['node', LEGACY_ENTRY] : ['bun', NEXT_ENTRY]
      const child = Bun.spawn(cmd, { cwd: dir, env, stdout: Bun.file(logFile), stderr: Bun.file(logFile) })
      children.push(child)
      const baseUrl = `http://127.0.0.1:${port}${BASE_PATH}`
      await waitHealthy(baseUrl, child, name, logFile)
      handles[name] = { name, baseUrl, configDir, metadataDir, logFile }
    }
    return { ...handles, stop: wrappedStop }
  } catch (err) {
    await wrappedStop()
    throw err
  }
}
