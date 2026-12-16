# Plan 3 · Shared tasks SH1–SH5

> Part of Plan 3. Read the index first: `docs/superpowers/plans/2026-12-16-plan-3-realtime-background.md` (Global Constraints, Review Focus, rulings, area table, merges, shared files). One worker runs SH1–SH5 in order on `modernize/p3-shared`; the coordinator merges the branch into `feat/modernize-stack` before any area starts. Each task ends with `cd server && bun test` → pass, `bunx tsc --noEmit -p server` and `-p contract` → clean, `bun contract/src/run.ts` → all cases match, then its commit.

The Interfaces blocks below are what the area planners and workers code against. A name or signature here changes only by a Plan 3 ruling.

### Task SH1: Port additions, port context, task service (`TaskPort`)

**Files:**
- Create: `server/src/ports/context.ts`, `server/src/realtime/task-service.ts`, `server/test/realtime/task-service.test.ts`
- Modify: `server/src/ports.ts` (P3-R1 additions only), `server/src/ports/noop.ts`, `server/test/helpers/recording-ports.ts`, `server/test/ports/*.test.ts` (whatever asserts the port shapes)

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
- Produces (`ports.ts`, P3-R1; existing members unchanged):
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
  export interface NotificationPort {      // gains (legacy `NotificationManager.js:22-140`), all fire-and-forget like legacy:
    onPodcastEpisodeDownloaded(item: LibraryItemExpanded, episode: PodcastEpisodeRow): Promise<void>
    onBackupCompleted(backup: { createdAt: number; fullPath: string; fileSize: number }, totalBackupCount: number, removedOldest: boolean): Promise<void>
    onBackupFailed(errorMsg: string): Promise<void>
    onRSSFeedFailed(feedUrl: string, numFailed: number, title: string): Promise<void>
    onRSSFeedDisabled(feedUrl: string, numFailed: number, title: string): Promise<void>
  }
  ```
- Produces (`ports/noop.ts`): every new member does nothing / answers idle (`checkShouldIgnoreFilePath` → `false`, `runEpisodeCheck` → `Promise.resolve(false)`, `scanFilesChanged` → `task.setFinished()` then resolve, notification hooks → `Promise.resolve()`); the no-op `TaskHandle` gets a real `id` (`crypto.randomUUID()`), `action` and `toJSON()`.
- Produces (`recording-ports.ts`): every new member recorded in `calls` like the existing ones (`{ port, method, args }`).
- Produces (`realtime/task-service.ts`): `export class TaskService implements TaskPort { constructor(ctx: PortContext) }`. Emits through `ctx.ports().realtime`. `tasksJSON()` answers listed tasks' `toJSON()` in insertion order.

Steps follow below (detail section).

### Task SH2: Socket.IO service (`RealtimePort`) and cover search over sockets

**Files:**
- Create: `server/src/realtime/socket-service.ts`, `server/src/realtime/cover-search.ts`, `server/test/realtime/socket-service.test.ts`, `server/test/realtime/cover-search.test.ts`
- Modify: `server/src/services/tokens.ts` (+ `server/test/auth/*` token test file), `server/src/services/users.ts` (+ its test), `server/package.json`, root `bun.lock` (`socket.io@4.8.4`, `@socket.io/bun-engine@0.1.2`, standalone `shared: deps` commit), `server/PORTING.md` (Conventions: one bullet "Socket events: emit only through `deps.ports.realtime`")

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

**Files:**
- Create: `server/src/media/ffmpeg.ts`, `server/src/media/prober.ts`, `server/src/media/media-probe-data.ts`, `server/test/media/ffmpeg.test.ts`, `server/test/media/prober.test.ts`, `server/test/fixtures/media/tiny.mp3` (≤ 20 kB, 2 s, generated once with ffmpeg and committed; tags `title`, `artist`, `track 1/2`, one chapter-free stream) and `server/test/fixtures/media/tiny-chapters.m4b` (≤ 40 kB, two chapters, embedded cover)
- Modify: `server/PORTING.md` (Conventions: "ffmpeg/ffprobe only through `FfmpegRunner`")

**Interfaces:**
- Consumes: `AppConfig.ffmpegPath`, `AppConfig.ffprobePath` (exist).
- Produces (`media/ffmpeg.ts`):
  ```ts
  /** fluent-ffmpeg's `progress` fields that legacy reads (`timemark`), plus seconds parsed from it. */
  export interface FfmpegProgress { timemark: string; seconds: number }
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
- Produces (`media/media-probe-data.ts`): `export class MediaProbeData` with legacy's fields in legacy's order (`scanner/MediaProbeData.js`: `embeddedCoverArt`, `format`, `duration`, `size`, `audioStream`, `videoStream`, `bitRate`, `codec`, `timeBase`, `language`, `channelLayout`, `channels`, `sampleRate`, `chapters`, `audioMetaTags`, `trackNumber`, `trackTotal`, `discNumber`, `discTotal`) and its methods (`setData`, `setDataFromTone` only if legacy still calls it — check with `grep -rn setDataFromTone legacy/server`).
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
    downloads: BackgroundService // stop only: PD (kills the running download)
    mediaTools: BackgroundService // stop only: MT (encodes, embeds, open streams)
    notifications: BackgroundService // stop only: BN (pending sends dropped as legacy does on exit)
  }
  export const idleService: BackgroundService   // start/stop resolve at once
  /** `beforeListen`: streams, binaries, backups, cron, watcher in that order; `afterListen`: sockets. A failing start rejects (the server does not start, as in legacy). */
  export function startBackground(s: BackgroundServices, phase: 'beforeListen' | 'afterListen'): Promise<void>
  /** Legacy `Server.stop` order first (watcher, sockets), then downloads, mediaTools, cron, backups, notifications, binaries; each failure is logged with `logger.error` and the rest still stop. */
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
- Modify: `contract/src/types.ts` (socket case types), `contract/src/run.ts` (discovers and runs socket cases with `--case` and `--shard`), `contract/package.json` + root `bun.lock` (`socket.io-client@4.8.4`, dev, standalone `shared: deps` commit), `contract/README.md` (a "Socket cases" section), `.github/workflows/modernize-ci.yml` only if the contract job needs a change (it should not)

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
  }
  ```
  `Diff['kind']` gains `'socket'`. The transcript per client is `{ event: string; args: unknown[] }[]` in arrival order, normalised with the same root placeholders (`<ORIGIN>`, `<CONFIG>`, `<METADATA>`, `<MEDIA>`) and compared with `diffParsed`.
- Produces: `contract/sockets/<name>.ts` export `export const socketCases: SocketCase[]`, discovered like `cases/` (sorted, `index.ts` excluded); socket cases are run groups like HTTP cases (same isolation rules, same `--case` prefix match on `name`, same `--shard` split).
- Produces (`contract/src/sockets.ts`): `runSocketCase(server: ServerHandle, tokens: Tokens, c: SocketCase, stubOrigin?: string): Promise<SocketTranscript>` and `compareTranscripts(legacy: SocketTranscript, next: SocketTranscript, c: SocketCase): Diff[]`, with `export type SocketTranscript = Record<string, { event: string; args: unknown[] }[]>`. Every client is disconnected at the end of its case, then the harness waits `settleMs`, so no socket leaks into the next case.

---

## Task detail

(Steps for SH1–SH5 follow.)
