import { Database } from 'bun:sqlite'
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { FIXTURE_BUILD_ROOTS } from '../fixtures/roots'
import { expandRoots, replacePathRoots } from './roots'

export const BASE_PATH = '/audiobookshelf'
const REPO_ROOT = path.resolve(import.meta.dir, '../..')
const FIXTURES = path.join(REPO_ROOT, 'contract/fixtures')
const HELPERS = path.join(FIXTURES, 'bin')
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
  /** The server process, or the `docker run` client when the server runs from an image. */
  pid: number
  /** Its container, when it runs from an image. */
  container?: string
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

/** The image a server runs from; unset or empty means the source tree. */
const imageOf = (name: ServerHandle['name']) => process.env[name === 'legacy' ? 'CONTRACT_LEGACY_IMAGE' : 'CONTRACT_NEXT_IMAGE'] || undefined

/**
 * `docker run` for one server. Host network and the temp root at the same path: ports, stub origins and every path in the database
 * mean the same inside and outside. The caller's user, so the harness can read and delete what the server wrote. `--pull never`:
 * a mistyped name must not run a stranger's image. Only `env` is passed; the binaries are the image's own.
 */
export function containerArgs(image: string, run: { name: string; tmpRoot: string; env: Record<string, string> }): string[] {
  return [
    'docker', 'run', '--rm', '--pull', 'never', '--name', run.name, '--network', 'host',
    '--user', `${process.getuid!()}:${process.getgid!()}`,
    '--mount', `type=bind,source=${run.tmpRoot},target=${run.tmpRoot}`,
    // A case's env may name a helper script there (a slow ffmpeg).
    '--mount', `type=bind,source=${HELPERS},target=${HELPERS},readonly`,
    ...Object.entries(run.env).flatMap(([k, v]) => ['--env', `${k}=${v}`]),
    image
  ]
}

interface Running {
  child: Child
  container?: string
  /** Ended by a kill, not by its own shutdown. */
  killed?: boolean
  /** Removes the container when its stdin closes without a line, so also when this process is killed with SIGKILL. */
  watchdog?: { stdin: { write(line: string): unknown; end(): unknown }; unref(): void }
}

function startWatchdog(container: string): Running['watchdog'] {
  // Ctrl-C reaches the whole process group: the watchdog ignores it and waits for its stdin. A line means the container has ended.
  // It tries for 10 s: a kill during `docker run` can come before the container exists (`docker rm -f` answers 0 for a missing one).
  const script = `trap "" INT TERM HUP
read -r _ && exit
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
  docker container inspect "$1" && docker rm -f "$1" && exit
  sleep 0.5
done >/dev/null 2>&1`
  const watchdog = Bun.spawn(['sh', '-c', script, 'sh', container], { stdin: 'pipe', stdout: 'ignore', stderr: 'ignore' })
  watchdog.unref()
  return watchdog
}

/** SIGKILL to the `docker run` client would leave its container running. */
function forceKill({ child, container }: Running) {
  if (child.exitCode !== null) return
  if (container) Bun.spawnSync(['docker', 'rm', '-f', container])
  child.kill('SIGKILL')
}

/** The container has ended by itself: its watchdog has nothing to do. */
function dismiss(watchdog: Running['watchdog']) {
  watchdog?.stdin.write('done\n')
  watchdog?.stdin.end()
}

/** Longer than the new server's own limit for a stop (10 s). */
const STOP_MS = 12_000

/** False when the server had already ended, was killed, or did not end its stop well: the new server cuts a stuck stop off after 10 s and exits with 1. */
async function stopRunning(running: Running): Promise<boolean> {
  if (running.child.exitCode !== null) return false
  // Legacy only shuts down gracefully on SIGINT; the new server must too. `docker run` passes it on to the container.
  running.child.kill('SIGINT')
  const killer = setTimeout(() => {
    running.killed = true
    forceKill(running)
  }, STOP_MS)
  await running.child.exited
  clearTimeout(killer)
  if (running.killed) running.watchdog?.stdin.end()
  else dismiss(running.watchdog)
  return !running.killed && running.child.exitCode === 0
}

type OwnOpts = Pick<StartOpts, 'clientDist' | 'preload' | 'port'>
export type ServerDirs = Pick<ServerHandle, 'configDir' | 'metadataDir' | 'mediaDir'>

/** A temp root and the servers started in it. Everything is stopped and deleted by `stop()`, on a signal and at process exit. */
export function createRun(area: string) {
  const tmpRoot = realpathSync(mkdtempSync(path.join(tmpdir(), `abs-contract-${area}-`)))
  const servers = new Map<ServerHandle, Running>()
  const all: Running[] = []
  // Idempotent: concurrent and repeated calls (a second Ctrl-C included) share one shutdown, so nothing is deleted or
  // exited under a stop that is still waiting for the children. The handlers stay installed until it finishes.
  let stopping: Promise<void> | undefined
  const stop = () =>
    (stopping ??= (async () => {
      try {
        await Promise.all(all.map(stopRunning))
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
    all.forEach(forceKill)
    rmSync(tmpRoot, { recursive: true, force: true })
  }
  process.on('SIGINT', onSignal)
  process.on('SIGTERM', onSignal)
  process.on('exit', onExit)

  /** Start one server on existing dirs under `tmpRoot`, from its image when one is named, and wait until it is healthy. */
  async function start(name: ServerHandle['name'], dir: string, dirs: ServerDirs, fromCase?: Record<string, string>, own: OwnOpts = {}): Promise<ServerHandle> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await startOn(own.port ?? (await freePort()), name, dir, dirs, fromCase, own)
      } catch (err) {
        // Another process can take the port before the server binds it, more so when a container has to start first.
        if (own.port !== undefined || attempt === 3 || !/EADDRINUSE/.test(String(err))) throw err
      }
    }
  }

  async function startOn(port: number, name: ServerHandle['name'], dir: string, dirs: ServerDirs, fromCase: Record<string, string> | undefined, own: OwnOpts): Promise<ServerHandle> {
    const logFile = path.join(dir, 'server.log')
    const image = imageOf(name)
    const overrides = caseEnv(fromCase, {
      NODE_ENV: 'production',
      SKIP_BINARIES_CHECK: '1',
      PORT: String(port),
      HOST: '127.0.0.1',
      CONFIG_PATH: dirs.configDir,
      METADATA_PATH: dirs.metadataDir,
      ROUTER_BASE_PATH: BASE_PATH,
      // The default does not exist: a local client build must not change the answers. Legacy ignores it.
      CLIENT_DIST_PATH: own.clientDist ?? path.join(dir, 'no-client')
    })
    // Answers name the source (`docker` in both images) and the time zone (UTC in a container): a source tree beside an image must agree.
    const env = imageOf('legacy') || imageOf('next') ? { SOURCE: 'docker', TZ: Intl.DateTimeFormat().resolvedOptions().timeZone, ...overrides } : overrides
    const container = image && `abs-p5-contract-${crypto.randomUUID()}`
    const cmd = container ? containerArgs(image, { name: container, tmpRoot, env }) : name === 'legacy' ? ['node', LEGACY_ENTRY] : ['bun', ...(own.preload ? ['--preload', own.preload] : []), NEXT_ENTRY]
    writeFileSync(logFile, '') // the child's output does not shorten the log of an earlier start
    const child = Bun.spawn(cmd, { cwd: dir, env: container ? process.env : serverEnv(process.env, env), stdout: Bun.file(logFile), stderr: Bun.file(logFile) })
    const running: Running = { child, container, watchdog: container ? startWatchdog(container) : undefined }
    all.push(running)
    const baseUrl = `http://127.0.0.1:${port}${BASE_PATH}`
    await waitHealthy(baseUrl, port, child, name, logFile)
    const handle: ServerHandle = { name, baseUrl, ...dirs, logFile, pid: child.pid, container }
    servers.set(handle, running)
    return handle
  }

  return {
    tmpRoot,
    start,
    stop,
    /** Stop one server and keep its data. False when it had ended before, or had to be killed. */
    stopServer: (handle: ServerHandle) => stopRunning(servers.get(handle)!),
    /** End one server like a power cut: no shutdown code runs. */
    async killServer(handle: ServerHandle) {
      const running = servers.get(handle)!
      running.killed = true
      if (running.container) Bun.spawnSync(['docker', 'kill', '--signal', 'KILL', running.container])
      else running.child.kill('SIGKILL')
      await running.child.exited
      dismiss(running.watchdog)
    }
  }
}

/** Copy the fixture's config and metadata into `dir` and point every recorded path at the copies. */
export function copyFixture(dir: string, mediaDir: string): ServerDirs {
  const configDir = path.join(dir, 'config')
  const metadataDir = path.join(dir, 'metadata')
  copyTree(path.join(FIXTURES, 'data/config'), configDir)
  copyTree(path.join(FIXTURES, 'data/metadata'), metadataDir)
  rewriteBuildRoots(path.join(configDir, 'absdatabase.sqlite'), {
    [FIXTURE_BUILD_ROOTS.media]: mediaDir,
    [FIXTURE_BUILD_ROOTS.config]: configDir,
    [FIXTURE_BUILD_ROOTS.metadata]: metadataDir
  })
  return { configDir, metadataDir, mediaDir }
}

export const copyMedia = (mediaDir: string) => copyTree(path.join(FIXTURES, 'media'), mediaDir)

export async function startServers(opts: StartOpts & { only: 'legacy' }): Promise<{ legacy: ServerHandle; next?: undefined; stop(): Promise<void> }>
export async function startServers(opts: StartOpts & { only: 'next' }): Promise<{ legacy?: undefined; next: ServerHandle; stop(): Promise<void> }>
export async function startServers(opts?: StartOpts & { only?: undefined }): Promise<{ legacy: ServerHandle; next: ServerHandle; stop(): Promise<void> }>
export async function startServers(opts: StartOpts & { only: 'legacy' | 'next' }): Promise<{ legacy?: ServerHandle; next?: ServerHandle; stop(): Promise<void> }>
export async function startServers(opts: StartOpts = {}): Promise<any> {
  if (opts.port !== undefined && !opts.only) throw new Error('startServers: `port` needs `only` (two servers cannot share one port)')
  const names = opts.only ? [opts.only] : (['legacy', 'next'] as const)
  if ((opts.clientDist || opts.preload) && names.includes('next') && imageOf('next')) throw new Error('startServers: `clientDist` and `preload` need the source tree: unset CONTRACT_NEXT_IMAGE (an image has its own client and start command)')
  const legacyFromSource = names.includes('legacy') && !imageOf('legacy')
  if (legacyFromSource && !existsSync(LEGACY_ENTRY)) {
    throw new Error(`${LEGACY_ENTRY} is missing. Build it first: scripts/fetch-legacy.sh && cd legacy && npm ci && npm run build:server`)
  }
  if (legacyFromSource && !(process.env.FFMPEG_PATH && process.env.FFPROBE_PATH)) {
    throw new Error('Set FFMPEG_PATH and FFPROBE_PATH (absolute paths): legacy refuses to start without them.')
  }

  const run = createRun(opts.area ?? 'run')
  try {
    // Read-only pair: one shared media copy, so both servers see byte-identical path strings (realpath: legacy scans with it).
    // Isolated group (`ownMedia`): a copy per server, because a case may change media files; the paths become <MEDIA>.
    const sharedMedia = path.join(run.tmpRoot, 'media')
    if (!opts.ownMedia) copyMedia(sharedMedia)

    // Copy and rewrite for every server first, then start any of them (spec order).
    const prepared = names.map((name) => {
      const dir = path.join(run.tmpRoot, name)
      const mediaDir = opts.ownMedia ? path.join(dir, 'media') : sharedMedia
      if (opts.ownMedia) copyMedia(mediaDir)
      const dirs = copyFixture(dir, mediaDir)
      opts.onStep?.(`prepare:${name}`, dirs)
      return { name, dir, dirs }
    })

    const handles: Record<string, ServerHandle> = {}
    for (const { name, dir, dirs } of prepared) {
      opts.onStep?.(`spawn:${name}`)
      handles[name] = await run.start(name, dir, dirs, opts.env, opts)
    }
    return { ...handles, stop: run.stop }
  } catch (err) {
    await run.stop()
    throw err
  }
}
