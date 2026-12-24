# Plan 3 · Shared tasks SH1–SH5

> Part of Plan 3. Read the index first: `docs/superpowers/plans/2026-12-16-plan-3-realtime-background.md` (Global Constraints, Review Focus, rulings, area table, merges, shared files). One worker runs SH1–SH5 in order on `modernize/p3-shared`; the coordinator merges the branch into `feat/modernize-stack` before any area starts. Each task ends with `cd server && bun test` → pass, `bunx tsc --noEmit -p server` and `-p contract` → clean, `bun contract/src/run.ts` → all cases match, then its commit.

The Interfaces blocks below are what the area planners and workers code against. A name or signature here changes only by a Plan 3 ruling.

### Task SH1: Port additions, port context, task service (`TaskPort`)

**Files:**
- Create: `server/src/ports/context.ts`, `server/src/realtime/task-service.ts`, `server/test/realtime/task-service.test.ts`
- Modify: `server/src/ports.ts` (P3-R1 and P3-R20 additions only), `server/src/ports/noop.ts`, `server/test/helpers/recording-ports.ts`, `server/test/ports/*.test.ts` (whatever asserts the port shapes)

**Interfaces:**
- Produces (`ports/context.ts`), what every Plan 3 service constructor takes first:
  ```ts
  export interface PortContext {
    config: AppConfig; db: Db; settings: SettingsService; users: UserService; libraries: LibraryService
    libraryItems: LibraryItemService; tokens: TokenService; filterData: FilterDataCache
    /** The other ports (`ports().scan`, …). Read at call time only. */
    ports(): Plan3Ports
    /** The composed deps (`deps().areas.<area>`, `deps().shares`, `deps().feeds`). Throws `Error('deps read before buildDeps finished')` if read before composition ends: never read in a constructor. */
    deps(): AppDeps
  }
  ```
- Produces (`ports.ts`, P3-R1 and P3-R20; existing members unchanged):
  ```ts
  /** Legacy `Task.toJSON()` (`objects/Task.js:39-59`), keys in this order. */
  export interface TaskJSON {
    id: string; action: string; data: Record<string, unknown>
    title: string; titleKey: string | null; titleSubs: string[] | null
    description: string | null; descriptionKey: string | null; descriptionSubs: string[] | null
    error: string | null; errorKey: string | null; errorSubs: string[] | null
    showSuccess: boolean; isFailed: boolean; isFinished: boolean; startedAt: number; finishedAt: number | null
  }
  export interface TaskHandle {            // gains id, action, toJSON
    readonly id: string                    // uuid v4, set at creation (legacy `setData`)
    readonly action: string
    data: Record<string, unknown>
    setFinished(desc?: TaskString | null, clearDescription?: boolean): void
    setFailed(msg: TaskString): void
    toJSON(): TaskJSON
  }
  export interface TaskPort {              // gains createTask, addTask, createAndEmitFailedTask, useQueuedEmbedMetadata
    tasksJSON(): unknown[]
    createAndAddTask(action: string, title: TaskString, description: TaskString | null, showSuccess: boolean, data?: Record<string, unknown>): TaskHandle
    taskFinished(task: TaskHandle): void
    queuedEmbedMetadata(): unknown
    /** Legacy `new Task()` + `task.setData(...)`: not listed, no event (AbMerge/AudioMetadata queue it first). */
    createTask(action: string, title: TaskString, description: TaskString | null, showSuccess: boolean, data?: Record<string, unknown>): TaskHandle
    /** Legacy `TaskManager.addTask`: list it, emit `task_started` with `toJSON()` to every authed client. */
    addTask(task: TaskHandle): void
    /** Legacy `TaskManager.createAndEmitFailedTask`: never listed; emits `task_started` with the failed task's JSON. */
    createAndEmitFailedTask(action: string, title: TaskString, description: TaskString | null, error: TaskString): TaskHandle
    /** MT registers `AudioMetadataManager.getQueuedTaskData`; until then `queuedEmbedMetadata()` answers `[]`. */
    useQueuedEmbedMetadata(fn: () => unknown): void
  }
  /** Legacy `Watcher.pendingFileUpdates` entry (`Watcher.js:310-316`), keys in this order. */
  export interface PendingFileUpdate { path: string; relPath: string; folderId: string; libraryId: string; type: 'added' | 'deleted' | 'renamed' }
  export interface LibraryScanPort {       // gains:
    /** Legacy `LibraryScanner.setCancelLibraryScan` (socket `cancel_scan`, `Server.js:163`). */
    setCancelLibraryScan(libraryId: string): void
    /** Legacy `LibraryScanner.scanFilesChanged(pendingFileUpdates, pendingTask)` (the watcher's batch, `Server.js:217`). Finishes the task. */
    scanFilesChanged(updates: PendingFileUpdate[], task: TaskHandle): Promise<void>
  }
  export interface WatcherPort {           // gains (legacy `Watcher.js:356-420`):
    addIgnoreDir(path: string): void
    removeIgnoreDir(path: string): void
    /** `Watcher.ignoreFilePathsDownloading.add(path)` / `.delete(path)` (`PodcastManager.js:116,181`). */
    ignoreDownloadingPath(path: string): void
    unignoreDownloadingPath(path: string): void
    checkShouldIgnoreFilePath(path: string): boolean
  }
  export interface PodcastDownloadPort {   // gains:
    /** Legacy `PodcastManager.runEpisodeCheck(libraryItem)` (cron, `CronManager.js:204`): resolves whether to keep auto-downloading. */
    runEpisodeCheck(item: LibraryItemExpanded): Promise<boolean>
  }
  export interface BackupPort {            // gains:
    /** Legacy `BackupManager.updateCronSchedule()`: reschedules from `serverSettings.backupSchedule` (WC's `CronPort.updateBackupCronSchedule` calls it). */
    updateCronSchedule(): void
  }
  export interface CronPort {              // gains (P3-R20; WC4 implements, BN5 calls it after a restore):
    /** Stops every library scan and podcast cron and schedules them again from the DB (legacy `init` minus the nightly cron and the start-up cleanup), so crons of libraries and podcasts that no longer exist are dropped and the ones that exist run. No legacy equivalent: legacy kept its crons until restart. */
    reload(): Promise<void>
  }
  export interface NotificationPort {      // gains (legacy `NotificationManager.js:22-140`), all fire-and-forget like legacy:
    onPodcastEpisodeDownloaded(item: LibraryItemExpanded, episode: PodcastEpisodeRow): Promise<void>
    onBackupCompleted(backup: { createdAt: number; fullPath: string; fileSize: number }, totalBackupCount: number, removedOldest: boolean): Promise<void>
    onBackupFailed(errorMsg: string): Promise<void>
    onRSSFeedFailed(feedUrl: string, numFailed: number, title: string): Promise<void>
    onRSSFeedDisabled(feedUrl: string, numFailed: number, title: string): Promise<void>
  }
  ```
- Produces (`ports/noop.ts`): every new member does nothing / answers idle (`checkShouldIgnoreFilePath` → `false`, `runEpisodeCheck` → `Promise.resolve(false)`, `cron.reload` → `Promise.resolve()`, `scanFilesChanged` → `task.setFinished()` then resolve, notification hooks → `Promise.resolve()`); the no-op `TaskHandle` gets a real `id` (`crypto.randomUUID()`), `action` and `toJSON()`.
- Produces (`recording-ports.ts`): every new member recorded in `calls` like the existing ones (`{ port, method, args }`).
- Produces (`realtime/task-service.ts`): `export class TaskService implements TaskPort { constructor(ctx: PortContext) }`. Emits through `ctx.ports().realtime`. `tasksJSON()` answers listed tasks' `toJSON()` in insertion order.

Steps: "SH1 steps" in the Task detail section.

### Task SH2: Socket.IO service (`RealtimePort`) and cover search over sockets

**Files:**
- Create: `server/src/realtime/socket-service.ts`, `server/src/realtime/cover-search.ts`, `server/test/realtime/socket-service.test.ts`, `server/test/realtime/cover-search.test.ts`
- Modify: `server/src/services/tokens.ts` (+ `server/test/auth/*` token test file), `server/src/services/users.ts` (+ its test), `server/package.json`, root `bun.lock` (`socket.io@4.8.4`, `@socket.io/bun-engine@0.1.2`, dev `socket.io-client@4.8.4`; standalone `shared: deps` commit), `server/PORTING.md` (Conventions: one bullet "Socket events: emit only through `deps.ports.realtime`")

**Interfaces:**
- Consumes: `PortContext` (SH1); `logSinks` (`lib/log-sinks.ts`: `addListener(socketId, level, send)`, `removeListener(socketId)`); `checkCanAccessLibraryItem(user, item)` (`auth/item-access.ts`); `isAdminOrUp(user)`; `libraryItemToOldJSONExpanded(item)` (`serializers/library-item.ts`); `userToJSONForPublic(user, sessions)` (`services/playback/sessions.ts`) with `ctx.deps().areas.playback.playbackSessions.sessions`; `ctx.deps().areas.metadata.bookFinder` / `podcastFinder`; `ctx.ports().scan.setCancelLibraryScan`.
- Produces (`services/tokens.ts`):
  ```ts
  export type SocketAuthFailure = 'Invalid token' | 'Invalid API key' | 'API key expired' | 'Token expired' | 'Invalid user'
  /** Legacy `SocketAuthority.authenticateSocket` checks (`SocketAuthority.js:273-331`), in that order; an expired API key is deactivated as `verifyAccessToken` does. */
  verifySocketToken(token: unknown): Promise<{ user: UserRow } | { message: SocketAuthFailure }>
  ```
- Produces (`services/users.ts`): `touchLastSeen(userId: string, at: Date): Promise<void>` — legacy `user.lastSeen = Date.now(); await user.save({ hooks: false })`: sets `lastSeen` and `updatedAt` (Sequelize still bumps `updatedAt`), in the house transaction idiom.
- Produces (`realtime/socket-service.ts`):
  ```ts
  export class SocketService implements RealtimePort {
    constructor(ctx: PortContext)
    // RealtimePort: emitter, clientEmitter, adminEmitter, libraryItemEmitter, libraryItemsEmitter, getUsersOnline (legacy semantics, SocketAuthority.js:30-130)
    /** The Socket.IO request for either mount path (`/socket.io/`, `${routerBasePath}/socket.io/` when the base path is set), or `undefined` for any other request. Called by the Bun `fetch` before Hono (Hono's base-path rewrite would merge the two paths). */
    handleRequest(request: Request, server: Bun.Server<unknown>): Promise<Response> | undefined
    /** Bun.serve options both engines share (`engine.handler()` of the first engine: `websocket` and `idleTimeout`). */
    serveOptions(): { websocket: Bun.WebSocketHandler<unknown>; idleTimeout: number }
    /** Accept connections (engines are created in the constructor, bound in `start`). */
    start(): Promise<void>
    /** Legacy `close()`: closes both io servers, disconnects every client. */
    stop(): Promise<void>
  }
  ```
  Handled client events: `auth`, `cancel_scan`, `search_covers`, `cancel_cover_search`, `set_log_listener`, `remove_log_listener`, `disconnect`, `message_all_users`, `ping`. Emitted by the service itself: `init`, `auth_failed`, `user_online`, `user_offline`, `admin_message`, `pong`, `log`, `cover_search_result|complete|error|provider_error|cancelled`. Server options: `cors: { origin: '*', methods: ['GET', 'POST'] }`, nothing else (Socket.IO 4.8 defaults, as legacy).
- Produces (`realtime/cover-search.ts`): `export class CoverSearch { constructor(ctx: PortContext); startSearch(requestId: string, query: { title: string; author?: string; provider?: string; podcast?: boolean }, onResult: (r: { provider: string; covers: string[]; total: number }) => void, onComplete: () => void, onError: (provider: string, message: string) => void): Promise<void>; cancelSearch(requestId: string): boolean }` — legacy `CoverSearchManager` (timeouts, provider fan-out, per-request abort) on A7's finders.

### Task SH3: ffmpeg/ffprobe runner, binary lookup, prober, cover extraction

> **Plan note (after execution, 2026-12-16):** legacy won over this task's text twice. (1) A binary path from the env that does not exist falls back to the `PATH` lookup, as legacy does. (2) `ffprobeJson` rejects with the `JSON.parse` error when ffprobe prints no JSON; a missing file returns ffprobe's own error JSON. `SKIP_BINARIES_CHECK` is ported in full, including the fatal case as a `start()` failure. See `server/porting/media.md`.

**Files:**
- Create: `server/src/media/ffmpeg.ts`, `server/src/media/prober.ts`, `server/src/media/media-probe-data.ts`, `server/test/media/ffmpeg.test.ts`, `server/test/media/prober.test.ts`, `server/test/fixtures/media/tiny.mp3` (≤ 20 kB, 2 s, generated once with ffmpeg and committed; tags `title`, `artist`, `track 1/2`, one chapter-free stream) and `server/test/fixtures/media/tiny-chapters.m4b` (≤ 40 kB, two chapters, embedded cover)
- Modify: `server/PORTING.md` (Conventions: "ffmpeg/ffprobe only through `FfmpegRunner`")

**Interfaces:**
- Consumes: `AppConfig.ffmpegPath`, `AppConfig.ffprobePath` (exist).
- Produces (`media/ffmpeg.ts`):
  ```ts
  /** fluent-ffmpeg's `progress` fields that legacy reads (`timemark`, `targetSize`), plus seconds parsed from `timemark` (P3-R8). */
  export interface FfmpegProgress { timemark: string; seconds: number; targetSize: number /* fluent's parseInt of stderr `size=` in kB; NaN for `N/A` */ }
  export interface FfmpegRunOptions {
    signal?: AbortSignal                      // abort → SIGKILL the child, result `killed: true`
    onStderrLine?: (line: string) => void     // fluent's 'stderr' event, one line at a time
    onProgress?: (p: FfmpegProgress) => void  // from stderr `time=` lines, like fluent
    onStart?: (commandLine: string) => void   // fluent's 'start' (legacy logs it)
    stdin?: ReadableStream<Uint8Array>        // piped input (podcast download), else 'ignore'
  }
  export interface FfmpegResult { code: number | null; killed: boolean; stderrTail: string[] /* last 20 lines */ }
  export class FfmpegRunner {
    constructor(ctx: Pick<PortContext, 'config'>)
    /** Resolved paths: `FFMPEG_PATH`/`FFPROBE_PATH`, else `Bun.which('ffmpeg'|'ffprobe')`, else the bare name. */
    readonly ffmpegPath: string
    readonly ffprobePath: string
    /** Legacy `BinaryManager` path lookup only: logs which binaries were found (or an error naming the missing one); never downloads. */
    start(): Promise<void>
    /** Kills every running child (SIGKILL), waits for their exit. */
    stop(): Promise<void>
    ffmpeg(args: string[], opts?: FfmpegRunOptions): Promise<FfmpegResult>
    /** Legacy `libs/nodeFfprobe` exactly: `-hide_banner -loglevel fatal -show_error -show_format -show_streams -show_programs -show_chapters -show_private_data -print_format json <file>`; parsed JSON, or rejects with the stderr text. */
    ffprobeJson(file: string): Promise<Record<string, unknown>>
    /** Legacy `ffmpegHelpers.extractCoverArt(filepath, outputpath)` (`:51-75`): same arguments, resolves the output path or `false`. */
    extractCoverArt(file: string, outputPath: string): Promise<string | false>
  }
  ```
  Every argument list is passed as an array; an input file is always preceded by `-i`, so a name starting with `-` is never an option.
- Produces (`media/media-probe-data.ts`): `export class MediaProbeData` with legacy's fields in legacy's order (`scanner/MediaProbeData.js`: `embeddedCoverArt`, `format`, `duration`, `size`, `audioStream`, `videoStream`, `bitRate`, `codec`, `timeBase`, `language`, `channelLayout`, `channels`, `sampleRate`, `chapters`, `audioMetaTags`, `trackNumber`, `trackTotal`, `discNumber`, `discTotal`) and `setData` (legacy's other setter, `setDataFromTone`, has no caller in legacy: not ported).
- Produces (`media/prober.ts`), legacy `utils/prober.js`:
  ```ts
  export function probe(runner: FfmpegRunner, file: string, verbose?: boolean): Promise<MediaProbeData | { error: unknown }>
  export function rawProbe(runner: FfmpegRunner, file: string): Promise<Record<string, unknown> | { error: unknown }>
  ```
  with the same `{ error }` texts (`'Invalid media file: no audio or video streams found'`, `'Probe Failed'`, `raw.error.string`).

### Task SH4: Background seam and wiring (composition, start/stop, socket mount)

**Files:**
- Create: `server/src/ports/real.ts`, `server/src/background.ts`, `server/test/background.test.ts`, `server/test/ports/real.test.ts`
- Modify: `server/src/deps.ts` (`BaseDeps.background`), `server/src/composition.ts` (`createPorts` replaces `noopPorts`; `opts.ports` still wins for tests), `server/src/index.ts` (start/stop, socket `fetch` before Hono), `server/src/serve.ts` (`startServer` takes the socket serve options), `server/test/composition.test.ts`, `server/test/serve.test.ts`

**Interfaces:**
- Consumes: `SocketService` (SH2), `TaskService` (SH1), `FfmpegRunner` (SH3), `noopPorts` (Plan 2).
- Produces (`background.ts`):
  ```ts
  export interface BackgroundService { start(): Promise<void>; stop(): Promise<void> }
  /** One slot per long-running service, in legacy `Server.init` / `start` order (`Server.js:171-221, 259-345`). */
  export interface BackgroundServices {
    streams: BackgroundService   // 1 MT: PlaybackSessionManager.removeOrphanStreams
    binaries: BackgroundService  // 2 SH3: FfmpegRunner
    backups: BackgroundService   // 3 BN: BackupManager.init (+ its schedule)
    cron: BackgroundService      // 4 WC: CronManager.init(libraries)
    watcher: BackgroundService   // 5 WC: Watcher.initWatcher(libraries), or `[Server] Watcher is disabled`
    sockets: BackgroundService   // 6 SH2: after listen
    scan: BackgroundService      // stop only: SC2 (cancels running scans between items, P3-R16)
    downloads: BackgroundService // stop only: PD (kills the running download)
    mediaTools: BackgroundService // stop only: MT (encodes, embeds, open streams)
    notifications: BackgroundService // stop only: BN (pending sends dropped as legacy does on exit)
  }
  export const idleService: BackgroundService   // start/stop resolve at once
  /** `beforeListen`: streams, binaries, backups, cron, watcher in that order; `afterListen`: sockets. A failing start rejects (the server does not start, as in legacy). */
  export function startBackground(s: BackgroundServices, phase: 'beforeListen' | 'afterListen'): Promise<void>
  /** Legacy `Server.stop` order first (watcher, sockets), then scan, downloads, mediaTools, cron, backups, notifications, binaries; each failure is logged with `logger.error` and the rest still stop. */
  export function stopBackground(s: BackgroundServices): Promise<void>
  ```
- Produces (`ports/real.ts`):
  ```ts
  /** Production ports and their services. Each area replaces only its own lines (`// <port>: <area> replaces`), keeping the comment lines between them. */
  export function createPorts(ctx: PortContext): { ports: Plan3Ports; background: BackgroundServices; sockets: SocketService }
  ```
  After SH4: `realtime` = `SocketService`, `tasks` = `TaskService`, every other port = its `noopPorts` entry; `binaries` = the `FfmpegRunner`, `sockets` = the `SocketService`, every other slot `idleService`. The `FfmpegRunner` is also exposed for areas as `ctx.deps().media` (`BaseDeps.media: FfmpegRunner`).
- Produces (`deps.ts`): `BaseDeps` gains `background: BackgroundServices` and `media: FfmpegRunner`.
- Produces (`serve.ts`): `startServer(handler, config, socket?: { websocket: Bun.WebSocketHandler<unknown>; idleTimeout: number })`.

### Task SH5: Socket contract harness and the shared socket cases

**Files:**
- Create: `contract/src/sockets.ts`, `contract/sockets/shared.ts`, `contract/test/sockets.test.ts`
- Modify: `contract/src/types.ts` (socket case types, `dbMasks`, `contentBase64`), `contract/src/servers.ts` and `contract/test/servers.test.ts` (`onStep` dirs, P3-R21), `contract/src/run.ts` (discovers and runs socket cases with `--case` and `--shard`; `dbMasks` in the DB comparison; `contentBase64` in the multipart builder; `{{setup…}}` in socket steps), `contract/src/compare.ts` (if the DB comparison lives there), `contract/package.json` + root `bun.lock` (`socket.io-client@4.8.4`, dev, standalone `shared: deps` commit), `contract/README.md` (a "Socket cases" section), `.github/workflows/modernize-ci.yml` only if the contract job needs a change (it should not)

**Interfaces:**
- Produces (`types.ts`):
  ```ts
  export type SocketMount = 'root' | 'base'   // '/socket.io/' or '/audiobookshelf/socket.io/'
  export interface SocketClientSpec {
    as: Actor                                  // 'anon' connects without sending `auth`
    mount?: SocketMount                        // default 'base'
    transport?: 'websocket' | 'polling'        // default: the client's default (polling, then upgrade)
    /** Token sent with `auth` instead of the actor's access token (`{{refreshToken}}`, a literal bad token, `{{var:x}}`). */
    authToken?: string
  }
  export type SocketStep =
    | { connect: string }                                  // connect the named client and, unless 'anon', emit `auth` with its token
    | { client: string; emit: string; args?: unknown[] }   // placeholders as in HTTP bodies
    | { client: string; waitFor: string; timeoutMs?: number } // default 5000; not received on a server → a diff `kind: 'socket'` (on legacy: a harness error, the case is wrong)
    | { http: ContractRequest }                            // sent to the same server; response not compared
    | { disconnect: string }
    | { sleep: number }
  export interface SocketCase {
    name: string                                           // starts with 'sockets: '
    clients: Record<string, SocketClientSpec>
    steps: SocketStep[]
    /** Events recorded per client (default: every event except the engine's own). */
    record?: Record<string, string[]>
    /** JSON pointers into the transcript `/<client>/<index>/args/...` allowed to differ; reason comment next to each, like `allow`. */
    allow?: string[]
    /** Wait after the last step before comparing (default 300 ms). */
    settleMs?: number
    mutates?: boolean; pairGroup?: string; env?: Record<string, string>; setup?: ContractRequest[]; dbTables?: string[]
    dbMasks?: Record<string, string[]>                     // as ContractCase.dbMasks below
  }
  ```
  Also produced in `types.ts` (P3-R11, the areas' harness needs):
  - `ContractCase.dbMasks?: Record<string, string[]>`: table name → regex sources applied to that table's string column values on both sides before the `dbTables` comparison (each match becomes `<MASKED>`), a reason comment per entry as for `bodyMasks`. Used for inodes and file times inside `libraryFiles` / `audioFiles` / `ebookFile` / `audioFile` JSON, which differ by construction between the two servers' media copies.
  - `ContractRequest.multipart.files[]` gains `contentBase64?: string` (BN-R3): the file part is sent as those bytes instead of `content` (UTF-8 only).
  - `contract/src/servers.ts`: `StartOpts.onStep` becomes `(step: string, dirs?: { configDir: string; metadataDir: string; mediaDir: string }) => void`, the dirs passed with `prepare:<name>` only (P3-R21: WC1's legacy comparison plants rows in that server's DB before it starts). Existing callers unchanged.
  - Placeholders (`{{accessToken}}`, `{{var:x}}`, `{{stubOrigin}}`, `{{media}}`, and `{{setup.<n>.<key>…}}` from the case's `setup` responses on that server) are filled in socket `http` steps and `emit` args exactly as in HTTP cases.
  `Diff['kind']` gains `'socket'`. The transcript per client is `{ event: string; args: unknown[] }[]` in arrival order, normalised with the same root placeholders (`<ORIGIN>`, `<CONFIG>`, `<METADATA>`, `<MEDIA>`) and compared with `diffParsed`.
- Produces: `contract/sockets/<name>.ts` export `export const socketCases: SocketCase[]`, discovered like `cases/` (sorted, `index.ts` excluded); socket cases are run groups like HTTP cases (same isolation rules, same `--case` prefix match on `name`, same `--shard` split).
- Produces (`contract/src/sockets.ts`): `runSocketCase(server: ServerHandle, tokens: Tokens, c: SocketCase, stubOrigin?: string): Promise<SocketTranscript>` and `compareTranscripts(legacy: SocketTranscript, next: SocketTranscript, c: SocketCase): Diff[]`, with `export type SocketTranscript = Record<string, { event: string; args: unknown[] }[]>`. Every client is disconnected at the end of its case, then the harness waits `settleMs`, so no socket leaks into the next case.

---

## Task detail

Each task's tests use `recordingPorts()` for the ports it does not own, and `makeApp({ ports })` / `buildDeps(config, { ports })` for whole-app tests, as in Plan 2.

### SH1 steps

- [ ] **Step 1: Write the failing tests** in `server/test/realtime/task-service.test.ts` (a `TaskService` built with a `PortContext` whose `ports()` answers `recordingPorts().ports`):
  - `createAndAddTask lists the task and emits task_started`: `createAndAddTask('library-scan', { text: 'Scanning "Books"', key: 'MessageTaskScanningLibrary', subs: ['Books'] }, null, true, { libraryId: 'L1' })` → `tasksJSON()` has one entry; `calls` has `realtime.emitter('task_started', json)`; `Object.keys(json)` equals the `TaskJSON` key list in order; `json.titleKey === 'MessageTaskScanningLibrary'`, `json.titleSubs` equals `['Books']`, `json.description === null`, `json.descriptionKey === null`, `json.isFinished === false`, `json.finishedAt === null`, `json.data` equals `{ libraryId: 'L1' }` and is a copy (mutating `task.data` later does not change an earlier JSON).
  - `a title without key or subs gives null key and subs` (legacy `|| null`).
  - `taskFinished removes a listed task and emits task_finished once`: second call → no second emit (legacy `some(...)` guard).
  - `createTask neither lists nor emits; addTask then does both`.
  - `createAndEmitFailedTask emits task_started with isFailed and isFinished true, error fields set, and never lists it`.
  - `setFinished(desc) replaces the description; setFinished(null, true) clears it; setFailed sets error and finishes` (each checks `toJSON()`).
  - `queuedEmbedMetadata answers [] until useQueuedEmbedMetadata registers a function, then its result`.
  - In `server/test/ports/` (the file that checks the no-op ports): the no-op `TaskHandle` has a uuid `id` and `toJSON().action`; `noop.scan.scanFilesChanged(updates, task)` finishes the task; `noop.watcher.checkShouldIgnoreFilePath('/x')` is `false`; `noop.podcastDownloads.runEpisodeCheck(item)` resolves `false`; `noop.cron.reload()` resolves; every P3-R1 and P3-R20 member exists on `recordingPorts().ports` and records its call.
- [ ] **Step 2: Run** `cd server && bun test test/realtime test/ports` → FAIL (`TaskService` missing, members missing).
- [ ] **Step 3: Implement** the P3-R1 and P3-R20 additions in `ports.ts` exactly as in the Interfaces block, the no-op and recording entries, `ports/context.ts`, and `TaskService`. Ids from `crypto.randomUUID()`. `tasksJSON()` returns the listed tasks' JSON; legacy `setFailed` also sets `failedAt`, which is not in `toJSON()`: do not add it.
- [ ] **Step 4: Run** `cd server && bun test` → PASS; `bunx tsc --noEmit -p server` → clean (every Plan 2 caller of `TaskHandle` still compiles).
- [ ] **Step 5: Commit** `feat(server): task service and the plan 3 port additions (P3-R1, P3-R20)`

### SH2 steps

- [ ] **Step 1: Dependencies.** `bun add --cwd server --exact socket.io@4.8.4 @socket.io/bun-engine@0.1.2` and `bun add --cwd server --dev --exact socket.io-client@4.8.4`; `bun install --frozen-lockfile` at the root → clean. Commit only `server/package.json` and `bun.lock`: `shared: deps socket.io 4.8.4, @socket.io/bun-engine 0.1.2, socket.io-client 4.8.4 (dev)`.
- [ ] **Step 2: Write the failing token and user tests.** Token tests (next to the existing `TokenService` tests): `verifySocketToken` answers `{ message: 'Invalid token' }` for garbage, a non-string, a refresh token and a token for a missing user; `'Invalid API key'` for an inactive key and for a key whose user is gone; `'API key expired'` for an expired key, which is then `isActive = 0` in the DB; `'Token expired'` for an expired access token; `'Invalid user'` for an inactive user; `{ user }` for a valid access token, an old non-expiring token and an active API key. `touchLastSeen`: after the call the row's `lastSeen` and `updatedAt` are the given time as Sequelize strings, nothing else changed.
- [ ] **Step 3: Write the failing socket tests** in `server/test/realtime/socket-service.test.ts`. Each test starts `Bun.serve({ port: 0, fetch: (r, s) => sockets.handleRequest(r, s) ?? new Response('no', { status: 404 }), ...sockets.serveOptions() })` with a `SocketService` on the test fixture DB, and connects `socket.io-client` (`forceNew: true`):
  - `auth with a valid token emits init { userId, username } to a user and { userId, username, usersOnline } to an admin` (key order checked; `usersOnline` entries are `userToJSONForPublic` plus `connections`).
  - `auth emits user_online to admins only, with userToJSONForPublic of the user`; `disconnect of an authed socket emits user_offline to admins`; `disconnect of an unauthed socket emits nothing`.
  - `a bad token emits auth_failed { message: 'Invalid token' }` and the socket stays connected and unauthed (it receives no `emitter` events).
  - `auth updates the user's lastSeen`.
  - `both mount paths connect when routerBasePath is set; only /socket.io/ when it is empty` (`ROUTER_BASE_PATH=''`); `both transports work` (`transports: ['polling']` and `['websocket']`).
  - `emitter skips unauthed sockets and applies the filter`; `clientEmitter reaches every socket of that user`; `adminEmitter reaches admin and root only`.
  - `libraryItemEmitter sends libraryItemToOldJSONExpanded only to users who can access the item`: a `tagged`-style user (tag hidden) gets nothing; `libraryItemsEmitter sends each user only their accessible items and nothing when none are`.
  - `getUsersOnline counts connections per user` (two sockets of one user → `connections: 2`).
  - `ping is answered with pong`; `message_all_users from an admin emits admin_message with payload.message (or '') to every authed client; from a user nothing is emitted`.
  - `cancel_scan from an admin calls ports.scan.setCancelLibraryScan(id); from a user it does not`.
  - `set_log_listener(2) from an admin delivers later log lines at INFO and above as log events (LogEntry keys); set_log_listener('2'), (7) and from a user are ignored; remove_log_listener and disconnect stop delivery`.
  - `stop closes both servers and disconnects clients` (client sees `disconnect`).
- [ ] **Step 4: Write the failing cover search tests** in `server/test/realtime/cover-search.test.ts` with fake finders (`bookFinder.search`, `podcastFinder.findCovers`): `search_covers` from an unauthed socket → `cover_search_error { requestId, error: 'Unauthorized' }`; without `title` → `cover_search_error { requestId, error: 'Invalid request parameters' }`; a book search over two providers → one `cover_search_result { requestId, provider, covers, total }` per provider with covers, then `cover_search_complete { requestId }`; a provider that throws → `cover_search_provider_error { requestId, provider, error }`; a provider slower than 10 s (fake timers) times out as legacy (`TimeoutError`, reported as a provider error); `cancel_cover_search` of a running search → `cover_search_cancelled { requestId }` and no later result; of an unknown id → nothing; `podcast: true` uses `podcastFinder.findCovers(title)` only. Provider list, cover extraction (`extractCoversFromResults`) and de-duplication exactly as `CoverSearchManager.js:117-245`.
- [ ] **Step 5: Run** `cd server && bun test test/realtime test/auth test/services` → FAIL.
- [ ] **Step 6: Implement** `verifySocketToken` (share the API-key branch with `verifyAccessToken`, so deactivation stays one code path), `touchLastSeen`, `CoverSearch`, and `SocketService`: two `Server` + `Engine` pairs like the spike (`docs/superpowers/spikes/2026-12-07-bun-hono-drizzle/src/server.ts:111-134`), `handleRequest` dispatches on the URL path (`/socket.io/` or `${routerBasePath}/socket.io/`), one shared websocket handler. Port `SocketAuthority.js` handler by handler; log lines with legacy's text (`[SocketAuthority] …`). The user object kept per client is re-read on each `auth` only (as legacy), so `checkCanAccessLibraryItem` sees the permissions of that moment. Where legacy reads `socket.request`, there is nothing (it never does in 2.38); `socket.handshake` stays unused.
- [ ] **Step 7: Run** `cd server && bun test` → PASS; `bunx tsc --noEmit -p server` → clean.
- [ ] **Step 8: Commit** `feat(server): socket.io service and cover search over sockets (RealtimePort)`

### SH3 steps

- [ ] **Step 1: Fixtures.** Generate `tiny.mp3` and `tiny-chapters.m4b` with ffmpeg (`-f lavfi -i sine=d=2`, the tags and chapters named in Files; the m4b gets a 16×16 cover as an attached picture). Commit them with the exact generating commands in `server/test/fixtures/media/README.md`.
- [ ] **Step 2: Write the failing tests** in `server/test/media/ffmpeg.test.ts` (real ffmpeg from `FFMPEG_PATH` or `PATH`, as CI has):
  - `ffmpeg resolves code 0 and calls onStart with the command line` (`['-i', tiny.mp3, '-f', 'null', '-']`).
  - `onProgress reports timemark and seconds from stderr time= lines` (decode `tiny-chapters.m4b` to null; last `seconds` ≥ 1.9).
  - `onProgress reports targetSize in kB` (unit test of the progress-line parser: `size=     256kB time=00:00:01.00 bitrate=…` → `targetSize === 256`; `size=N/A time=…` → `NaN`; parsed as fluent's `parseProgress` does).
  - `onStderrLine gets every stderr line; stderrTail keeps the last 20`.
  - `a non-zero exit resolves with that code` (missing input).
  - `abort kills the child: result killed true, no process left` (a 60 s `sine` input, abort after 200 ms; `ps -p <pid>` → gone).
  - `stop kills every running child`.
  - `a file named -evil.mp3 is read as an input, never an option`; `a path with it's ü #1.mp3 works` (copies of `tiny.mp3` in a temp dir).
  - `ffprobeJson returns format, streams and chapters for tiny-chapters.m4b` (2 chapters) and `rejects for a missing file`.
  - `extractCoverArt writes the attached picture and resolves the output path; resolves false for tiny.mp3 (no picture)`.
  - `the arguments of extractCoverArt equal legacy's`: build legacy's fluent-ffmpeg command for the same paths in a test helper (`require('../../../legacy/server/libs/fluentFfmpeg')`, `_getArguments()`), compare arrays.
  - `start logs the resolved ffmpeg and ffprobe paths; a missing binary logs an error naming it and start still resolves` (`FFMPEG_PATH=/nonexistent`).
- [ ] **Step 3: Write the failing prober tests** in `server/test/media/prober.test.ts`: for `tiny.mp3` and `tiny-chapters.m4b`, `probe(...)` deep-equals legacy `prober.probe(...)` run on the same file in the same test (require `legacy/server/utils/prober.js` with `FFPROBE_PATH` set; compare `JSON.parse(JSON.stringify(x))`), including `verbose = true`; `rawProbe` deep-equals legacy's; a text file → `{ error: 'Invalid media file: no audio or video streams found' }` or legacy's text, whichever legacy answers; a missing file → the same `{ error }` shape as legacy.
- [ ] **Step 4: Run** `cd server && bun test test/media` → FAIL.
- [ ] **Step 5: Implement** `FfmpegRunner` (one `Bun.spawn` per call, `stdout: 'ignore'` unless a caller needs it, stderr read line by line; children tracked in a `Set` for `stop()`), `MediaProbeData` and `prober.ts` (a line-for-line port of `utils/prober.js` parse functions).
- [ ] **Step 6: Run** `cd server && bun test` → PASS; `bunx tsc --noEmit -p server` → clean; `scripts/check-no-macos.sh` → clean.
- [ ] **Step 7: Commit** `feat(server): ffmpeg runner, binary lookup, prober`

### SH4 steps

- [ ] **Step 1: Write the failing tests.** `server/test/background.test.ts` with recording fake services (each logs `start:<slot>` / `stop:<slot>` into one array):
  - `beforeListen starts streams, binaries, backups, cron, watcher in that order and not sockets`; `afterListen starts sockets only`.
  - `a failing start rejects and later slots do not start`.
  - `stopBackground stops watcher, sockets, scan, downloads, mediaTools, cron, backups, notifications, binaries in that order`; `a failing stop is logged with logger.error and the next slots still stop`.
  `server/test/ports/real.test.ts`: `createPorts` answers a `SocketService` as `realtime`, a `TaskService` as `tasks`, the no-op entries for the other nine ports, `idleService` for the slots no area has filled; `ctx.deps()` read before composition throws `deps read before buildDeps finished`.
  `server/test/composition.test.ts`: `buildDeps(config)` (no `opts.ports`) starts nothing: a `socket.io-client` connect to `/socket.io/` of an app served from these deps without `startBackground(…, 'afterListen')` gets no `connect` within 500 ms, and the file test exits without a pending handle; `deps.media` is the `FfmpegRunner`.
  `server/test/serve.test.ts`: with socket options, a `GET /socket.io/?EIO=4&transport=polling` on the started server answers the Engine.IO open packet (`0{"sid":…`), on both mount paths when `ROUTER_BASE_PATH` is set; a plain API request still reaches Hono.
- [ ] **Step 2: Run** `cd server && bun test test/background.test.ts test/ports test/composition.test.ts test/serve.test.ts` → FAIL.
- [ ] **Step 3: Implement** `background.ts`, `ports/real.ts` (one line per port and per slot, each line followed by its `// <port>: <area> replaces` comment), `deps.ts` (`background`, `media`), `composition.ts` (`createPorts` with a `PortContext` whose `deps()` throws until `buildDeps` has composed `deps`), `index.ts` (after `buildDeps`: `startBackground(deps.background, 'beforeListen')`; `startServer((req, s) => sockets.handleRequest(req, s) ?? app.fetch(req, { server: s }), config, sockets.serveOptions())`; after listen: `startBackground(deps.background, 'afterListen')`; shutdown `stop`: `stopBackground(deps.background)` before `server.stop()`, then the existing share/sqlite closes), `serve.ts` (spread the socket options into both `Bun.serve` calls).
- [ ] **Step 4: Run** `cd server && bun test` → PASS; `bunx tsc --noEmit -p server` → clean; `bun contract/src/run.ts` → all cases match (`GET /api/users/online` now answers from the real socket service: still `[]` with no socket connected, as legacy).
- [ ] **Step 5: Manual check** with a real client: start the server on the contract fixture copy, `bun -e` a `socket.io-client` that connects to both paths with the `root` token → `init` received; SIGTERM the server → exits 0 within 10 s. Record the output in the task report.
- [ ] **Step 6: Commit** `feat(server): background start/stop seam, real ports, socket mount`

### SH5 steps

- [ ] **Step 1: Dependency.** `bun add --cwd contract --dev --exact socket.io-client@4.8.4` (skip if SH2's root lock already resolves it for `contract`); commit `shared: deps socket.io-client for the contract harness`.
- [ ] **Step 2: Write the failing harness tests** in `contract/test/sockets.test.ts` (a tiny in-process `socket.io` server per test, no ABS server):
  - `discovery loads sockets/*.ts sorted, excluding index.ts` (temp dir, like `discovery.test.ts`).
  - `a transcript records events per client in arrival order with their args`; `record limits the events kept`.
  - `waitFor that times out on the new server is a socket diff; on legacy it is a harness error`.
  - `compareTranscripts: equal transcripts → no diff; a different payload value → a socket diff at /<client>/<i>/args/<n>/...; allow masks that pointer; an extra event → a diff`.
  - `placeholders: {{accessToken}} in emit args and authToken become the actor's token on that server; <ORIGIN> normalised in payloads`; `{{setup.0.id}} in a socket http step's path and in emit args becomes the setup response's id on that server`.
  - `dbMasks: a masked "ino":"\d+" difference in a JSON text column is no diff; an unmasked one still is` (HTTP and socket cases).
  - `contentBase64: a multipart file sent as base64 bytes 0x00 0xff arrives unchanged` (the stub server echoes the part's bytes).
  - In `contract/test/servers.test.ts`: `onStep gets prepare:<name> with that server's dirs, before spawn:<name>` (the `configDir` holds `absdatabase.sqlite` at that moment).
  - `every client is disconnected after the case`.
  - `runGroups and --shard include socket cases; --case 'sockets: auth' selects by prefix`.
- [ ] **Step 3: Run** `cd contract && bun test` → FAIL.
- [ ] **Step 4: Implement** `contract/src/sockets.ts`, the types, and the `run.ts` integration (socket cases join `runGroups`; the shared read-only pair serves read-only socket cases; HTTP `setup`, `env`, `mutates`, `pairGroup`, `dbTables` mean what they mean for HTTP cases).
- [ ] **Step 5: Write the shared socket cases** in `contract/sockets/shared.ts` (each `name` starts `sockets: `):
  - `auth: root on base path, websocket` / `… polling` / `… root path, websocket` / `… polling` → `init`. Allowed: `/<client>/0/args/0/usersOnline/<i>/lastSeen` for each entry (reason: both servers write the wall clock on auth); nothing else.
  - `auth: user gets init without usersOnline`; `auth: apikey actor`; `auth: refresh token → Invalid token`; `auth: garbage → Invalid token`; `auth: re-auth on the same socket gets init again`.
  - `presence: admin sees user_online then user_offline for user` (admin connects first, `waitFor: 'init'`; user connects and auths; admin `waitFor: 'user_online'`; user disconnects; admin `waitFor: 'user_offline'`), `mutates: true` (`lastSeen` written), `dbTables: ['users']` with `lastSeen`/`updatedAt` allowed (reason: wall clock).
  - `ping: pong`; `message_all_users: admin → admin_message to user`; `message_all_users: user → nothing` (`record` limited to `admin_message`, `sleep: 500` before the end).
  - `cancel_scan: from a user is ignored` (nothing emitted); `set_log_listener: invalid level ignored` (no `log` within 500 ms after an HTTP request that logs).
  - `items: item_updated reaches only clients that can see the item`: `admin` and `tagged` connected; `http: PATCH /api/items/<Book 1>/media` with a title change as admin; `admin` `waitFor: 'item_updated'`; `tagged` records nothing (`Book 1` is tagged `adult`). `mutates: true`. Allow `updatedAt` pointers with the reason.
  - `tasks: match-all emits task_started and task_finished` only if `GET /api/libraries/<podcast library>/matchall` runs without a network call on the fixture (check legacy first; if it needs a provider, leave this case to the scanner's SC2 and note it in the task report).
- [ ] **Step 6: Run** `bun contract/src/run.ts --case 'sockets: '` → all match; `bun contract/src/run.ts` → all HTTP and socket cases match; `cd contract && bun test` → PASS; `bunx tsc --noEmit -p contract` → clean.
- [ ] **Step 7: README.** "Socket cases" section: case fields, steps, transcript pointers, how areas add `contract/sockets/<area>.ts`, parked socket files (`pending/plan3/<area>-needs-<area>.ts`, P3-R6), and that a payload legacy fills from the wall clock is allowed with a reason. One bullet each under the case options for `dbMasks` and `contentBase64`.
- [ ] **Step 8: Commit** `test(contract): socket contract harness and shared socket cases`; push the branch; `gh run list --branch modernize/p3-shared --limit 1` → `success`.
