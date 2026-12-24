import { Database } from 'bun:sqlite'
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { FIXTURE_BUILD_ROOTS } from '../fixtures/roots'
import { expandRoots, replacePathRoots } from './roots'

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
  /** The media copy this server scans; in a read-only pair both servers share one, in an isolated group each has its own. */
  mediaDir: string
  logFile: string
  pid: number
}

export interface StartOpts {
  /** Prefix for the temp dir names. */
  area?: string
  /** Start only one server (the other entry may not exist yet). */
  only?: 'legacy' | 'next'
  /** Extra environment for both servers (a case's `env`); validated by `caseEnv`. */
  env?: Record<string, string>
  /** Give each server its own media copy (isolated groups, so a case that changes media files can't affect the other server). Default: one shared copy. */
  ownMedia?: boolean
  /** The client build the new server serves (absolute). Default: none, so a local build cannot change the contract answers. */
  clientDist?: string
  /** A module the new server's Bun loads first (absolute path), e.g. a stand-in for `fetch`. */
  preload?: string
  /** A fixed port, for a server that takes over another one's origin. Only with `only`. Default: a free one. */
  port?: number
  /**
   * Called with `prepare:<name>` once a server's data is copied and rewritten (with that server's dirs, so a test can plant rows
   * in its DB before it starts), `spawn:<name>` just before it starts.
   */
  onStep?: (step: string, dirs?: { configDir: string; metadataDir: string; mediaDir: string }) => void
}

/** The server's own temp roots and origin mapped to placeholders; see `normalizeCaptured` and contract/README.md. */
export function rootPlaceholders(s: Pick<ServerHandle, 'configDir' | 'metadataDir' | 'mediaDir' | 'baseUrl'>): Record<string, string> {
  return { [s.configDir]: '<CONFIG>', [s.metadataDir]: '<METADATA>', [s.mediaDir]: '<MEDIA>', [new URL(s.baseUrl).origin]: '<ORIGIN>' }
}

/** Every fixture copy keeps mtimes, so `last-modified` and file ETags match on both servers. */
const copyTree = (src: string, dest: string) => cpSync(src, dest, { recursive: true, preserveTimestamps: true })

/**
 * Replace every recorded build root with its real temp path in every text value of every table, at a path boundary only
 * (`/x/media` rewrites `/x/media/a` but not `/x/media-x`; see `replacePathRoots`, which also handles roots that prefix each
 * other and new paths that contain an old root). Columns are discovered, not hardcoded; typeof() skips non-text values;
 * instr() (not LIKE) preselects candidate rows so `_`/`%` in paths aren't wildcards and matching is case-sensitive.
 * shortcut: rows are addressed by rowid, so a WITHOUT ROWID table would throw (loudly); the ABS schema has none.
 */
export function rewriteBuildRoots(dbFile: string, replacements: Record<string, string>) {
  const roots = Object.keys(expandRoots(replacements)) // every written form, so instr() preselects them all
  const db = new Database(dbFile)
  try {
    const tables = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()
    db.transaction(() => {
      for (const { name: t } of tables) {
        const cols = db.query<{ name: string }, [string]>('SELECT name FROM pragma_table_info(?)').all(t)
        for (const { name: c } of cols) {
          const candidates = db
            .query<{ rowid: number; v: string }, string[]>(`SELECT rowid, "${c}" AS v FROM "${t}" WHERE typeof("${c}") = 'text' AND (${roots.map((_, i) => `instr("${c}", ?${i + 1}) > 0`).join(' OR ')})`)
            .all(...roots)
          const update = db.query(`UPDATE "${t}" SET "${c}" = ?1 WHERE rowid = ?2`)
          for (const row of candidates) {
            const next = replacePathRoots(row.v, replacements)
            if (next !== row.v) update.run(next, row.rowid)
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

// Only these ambient variables reach a server: PATH, HOME, TMPDIR, LANG, LC_ALL (find binaries, temp space, locale) and the
// optional native-library paths FFMPEG_PATH, FFPROBE_PATH, NUSQLITE3_PATH, SQLITE_CUSTOM_LIB_PATH. Everything else the servers
// read (ALLOW_CORS, ALLOW_IFRAME, BACKUP_PATH, JWT_SECRET_KEY, SQLITE_MMAP_SIZE and the other SQLITE_* tuning vars, SOURCE,
// NODE_ENV, ...) would silently change behaviour between runs, so it is dropped; `overrides` are the harness's own settings.
const AMBIENT_ENV = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'FFMPEG_PATH', 'FFPROBE_PATH', 'NUSQLITE3_PATH', 'SQLITE_CUSTOM_LIB_PATH']

/** Run `stop`, log a failure, then always `exit(130)` (the shell's code for SIGINT). Injected so the failure branch is testable. */
export function exitAfter(stop: () => Promise<void>, exit: (code: number) => void, log: (...args: unknown[]) => void): Promise<void> {
  return stop()
    .catch((err) => log('contract: stopping servers failed:', err))
    .finally(() => exit(130))
}

// Set by the harness itself; a case cannot move them (the servers must stay on their own ports and temp dirs).
const HARNESS_ENV = ['PORT', 'HOST', 'CONFIG_PATH', 'METADATA_PATH', 'ROUTER_BASE_PATH', 'NODE_ENV', 'SKIP_BINARIES_CHECK', 'CLIENT_DIST_PATH']

/** A case's `env` under the harness settings; the harness wins, and a case that tries to set one of its variables is an error. */
export function caseEnv(fromCase: Record<string, string> | undefined, harness: Record<string, string>): Record<string, string> {
  for (const name of Object.keys(fromCase ?? {})) if (HARNESS_ENV.includes(name)) throw new Error(`case env may not set ${name} (the harness owns it)`)
  return { ...fromCase, ...harness }
}

export function serverEnv(ambient: Record<string, string | undefined>, overrides: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {}
  for (const k of AMBIENT_ENV) if (ambient[k] !== undefined) env[k] = ambient[k]!
  return { ...env, ...overrides }
}

/**
 * Healthy means: our child is alive, it logged that it bound this exact port (printed only after a successful listen, so a
 * stranger that grabbed the port between freePort() and spawn can't pass for it), and /healthcheck answers 200.
 */
async function waitHealthy(url: string, port: number, child: Child, name: string, logFile: string) {
  const deadline = Date.now() + 60_000
  const bound = `Listening on http://127.0.0.1:${port}`
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`${name} exited with code ${child.exitCode} before /healthcheck. Log tail:\n${tail(logFile)}`)
    if (existsSync(logFile) && readFileSync(logFile, 'utf8').includes(bound)) {
      try {
        if ((await fetch(`${url}/healthcheck`)).status === 200 && child.exitCode === null) return
      } catch {
        // not answering yet
      }
    }
    await Bun.sleep(150)
  }
  throw new Error(`${name} did not report listening on port ${port} and answer /healthcheck within 60s. Log tail:\n${tail(logFile)}`)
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
export async function startServers(opts: StartOpts & { only: 'next' }): Promise<{ next: ServerHandle; stop(): Promise<void> }>
export async function startServers(opts?: StartOpts & { only?: undefined }): Promise<{ legacy: ServerHandle; next: ServerHandle; stop(): Promise<void> }>
export async function startServers(opts: StartOpts = {}): Promise<any> {
  if (opts.port !== undefined && !opts.only) throw new Error('startServers: `port` needs `only` (two servers cannot share one port)')
  const names = opts.only ? [opts.only] : (['legacy', 'next'] as const)
  if (names.includes('legacy') && !existsSync(LEGACY_ENTRY)) {
    throw new Error(`${LEGACY_ENTRY} is missing. Build it first: scripts/fetch-legacy.sh && cd legacy && npm ci && npm run build:server`)
  }
  if (names.includes('legacy') && !(process.env.FFMPEG_PATH && process.env.FFPROBE_PATH)) {
    throw new Error('Set FFMPEG_PATH and FFPROBE_PATH (absolute paths): legacy refuses to start without them.')
  }
  if (names.includes('next') && !existsSync(NEXT_ENTRY)) throw new Error(`${NEXT_ENTRY} does not exist yet (Task 7). Use { only: 'legacy' } until then.`)

  const tmpRoot = realpathSync(mkdtempSync(path.join(tmpdir(), `abs-contract-${opts.area ?? 'run'}-`)))
  const children: Child[] = []
  // Idempotent: concurrent and repeated calls (a second Ctrl-C included) share one shutdown, so nothing is deleted or
  // exited under a stop that is still waiting for the children. The handlers stay installed until it finishes.
  let stopping: Promise<void> | undefined
  const stop = () =>
    (stopping ??= (async () => {
      try {
        await Promise.all(children.map(stopChild))
        rmSync(tmpRoot, { recursive: true, force: true })
      } finally {
        process.off('SIGINT', onSignal)
        process.off('SIGTERM', onSignal)
        process.off('exit', onExit)
      }
    })())
  const onSignal = () => void exitAfter(stop, process.exit, console.error)
  // Last resort (crash, process.exit): no time to wait for graceful shutdown.
  const onExit = () => {
    for (const c of children) c.kill('SIGKILL')
    rmSync(tmpRoot, { recursive: true, force: true })
  }
  process.on('SIGINT', onSignal)
  process.on('SIGTERM', onSignal)
  process.on('exit', onExit)

  try {
    // Read-only pair: one shared media copy, so both servers see byte-identical path strings (realpath: legacy scans with it).
    // Isolated group (`ownMedia`): a copy per server, because a case may change media files; the paths become <MEDIA>.
    const sharedMedia = path.join(tmpRoot, 'media')
    if (!opts.ownMedia) copyTree(path.join(FIXTURES, 'media'), sharedMedia)

    // Copy and rewrite for every server first, then start any of them (spec order).
    const prepared = names.map((name) => {
      const dir = path.join(tmpRoot, name)
      const configDir = path.join(dir, 'config')
      const metadataDir = path.join(dir, 'metadata')
      const mediaDir = opts.ownMedia ? path.join(dir, 'media') : sharedMedia
      if (opts.ownMedia) copyTree(path.join(FIXTURES, 'media'), mediaDir)
      copyTree(path.join(FIXTURES, 'data/config'), configDir)
      copyTree(path.join(FIXTURES, 'data/metadata'), metadataDir)
      rewriteBuildRoots(path.join(configDir, 'absdatabase.sqlite'), {
        [FIXTURE_BUILD_ROOTS.media]: mediaDir,
        [FIXTURE_BUILD_ROOTS.config]: configDir,
        [FIXTURE_BUILD_ROOTS.metadata]: metadataDir
      })
      opts.onStep?.(`prepare:${name}`, { configDir, metadataDir, mediaDir })
      return { name, dir, configDir, metadataDir, mediaDir }
    })

    const handles: Record<string, ServerHandle> = {}
    for (const { name, dir, configDir, metadataDir, mediaDir } of prepared) {
      const port = opts.port ?? (await freePort())
      const logFile = path.join(dir, 'server.log')
      const env = serverEnv(process.env, caseEnv(opts.env, {
        NODE_ENV: 'production',
        SKIP_BINARIES_CHECK: '1',
        PORT: String(port),
        HOST: '127.0.0.1',
        CONFIG_PATH: configDir,
        METADATA_PATH: metadataDir,
        ROUTER_BASE_PATH: BASE_PATH,
        // The default does not exist: a local client build must not change the answers. Legacy ignores it.
        CLIENT_DIST_PATH: opts.clientDist ?? path.join(dir, 'no-client')
      }))
      const cmd = name === 'legacy' ? ['node', LEGACY_ENTRY] : ['bun', ...(opts.preload ? ['--preload', opts.preload] : []), NEXT_ENTRY]
      opts.onStep?.(`spawn:${name}`)
      const child = Bun.spawn(cmd, { cwd: dir, env, stdout: Bun.file(logFile), stderr: Bun.file(logFile) })
      children.push(child)
      const baseUrl = `http://127.0.0.1:${port}${BASE_PATH}`
      await waitHealthy(baseUrl, port, child, name, logFile)
      handles[name] = { name, baseUrl, configDir, metadataDir, mediaDir, logFile, pid: child.pid }
    }
    return { ...handles, stop }
  } catch (err) {
    await stop()
    throw err
  }
}
