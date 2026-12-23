# Plan 3 · Watcher + cron (WC1–WC4)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> Part of Plan 3. Read the index first: `docs/superpowers/plans/2026-12-16-plan-3-realtime-background.md` (Global Constraints, Review Focus, rulings, area table, merges, shared files), then the Interfaces blocks of `2026-12-16-plan-3-shared.md` (SH1 `PortContext`, `TaskPort`, `WatcherPort` additions, `PendingFileUpdate`; SH4 `BackgroundService`, `createPorts`). One worker runs WC1–WC4 in order on `modernize/p3-watcher-cron`, branched from `feat/modernize-stack` after SH merged. Each task ends with `cd server && bun test` → pass, `bunx tsc --noEmit -p server` and `-p contract` → clean, `scripts/check-no-macos.sh` → clean, `bun contract/src/run.ts` → all cases match, then its commit.

**Goal:** `WatcherPort` and `CronPort` become real services: library folders are watched and changed files reach the scanner in legacy's batches, the nightly cleanup, library scan and podcast episode check crons run on legacy's schedules, and legacy's start-up DB cleanup (`cleanDatabase`, every step but the short-session one Plan 2 ported) runs once at start and after a restore (P3-R4, P3-R5, P3-R21); after a restore the library scan and podcast crons are rebuilt from the DB (`CronPort.reload`, P3-R20).

**Architecture:** Shared pieces first (WC1, three `shared:` commits other areas wait for): a TypeScript port of legacy's vendored node-cron scheduler (`lib/cron.ts`, also used by BN for the backup schedule), `lib/file-ignore.ts` (also used by the scanner) and `db/startup-cleanup.ts` (also used by BN's restore). Then legacy's vendored `watcher` 2.3.1 copied unchanged apart from its platform constants (`lib/watcher/`). Then two service classes in `server/src/watcher-cron/`, built in `ports/real.ts` with a `PortContext`, which reach the scanner, tasks, podcasts, backups, playback sessions and shares only through `ctx.ports()` / `ctx.deps()` at call time. Long-running work starts in `start()` (SH4 slots `cron` 4 and `watcher` 5) and every timer and watcher ends in `stop()`.

**Tech Stack:** Bun 1.4.5, TypeScript (strict), Drizzle on `bun:sqlite`, `bun test`, the `contract/` harness with SH5 socket cases. No new npm dependency (both libraries are legacy's vendored code).

**Spec:** `docs/superpowers/specs/2026-12-07-stack-modernization-design.md` §5.2 (Realtime and Background work). Legacy owned here: `legacy/server/Watcher.js`, `legacy/server/managers/CronManager.js`, `legacy/server/libs/watcher/`, `legacy/server/libs/nodeCron/`, plus `Database.cleanDatabase` (`Database.js:680-816`) and the two expiry helpers the start-up and the nightly cron run (`Database.js:818-842`, `models/Session.js:41`, `models/ApiKey.js:141`): the six orphan steps (`:681-775`, P3-R21), duplicate `mediaProgresses`, `cleanupExpiredSessions`, `deactivateExpiredApiKeys`. Not here: the short-session step (`:777-787`), which Plan 2 ported as `PlaybackSessionService.removeShortSessions` (P2-R11, run at `buildDeps` by `areas/playback.ts`) and `fileUtils.shouldIgnoreFile` / `getFileMTimeMs` (`utils/fileUtils.js:94,151`).

## Global Constraints

The index's Global Constraints hold. Restated where this area meets them:

- Constructors do no I/O and start no timers or watchers; `start()` / `stop()` are called only from `server/src/background.ts` (slots `cron`, `watcher`). After `stop()` no timer, cron task, file-add poll or watcher handle is left (tests check it with a process that must exit).
- Areas reach each other only through `ctx.ports().<port>` and `ctx.deps().<…>` read at call time, never in a constructor.
- No new behaviour: same log lines (text and level), same task titles, keys and data, same events (through `TaskPort` only; this area emits nothing on `realtime` itself).
- Legacy bugs are kept and get a row in `server/porting/watcher-cron.md` (created by WC1): see each task's "Rows".
- Linux only: legacy's `filePathToPOSIX` changes nothing off Windows and is not ported (say so in a one-line comment where legacy calls it, as `services/podcasts/create.ts:111` does). The vendored watcher keeps no macOS branch (`scripts/check-no-macos.sh` greps `darwin`).
- Cron times use the process's local time zone (container `TZ`), as legacy (no `timezone` option is passed anywhere).
- Shared files this area touches, at these lines only: `server/src/ports/real.ts` (the `watcher` and `cron` port lines and the `cron` / `watcher` slot lines), `server/src/lib/cron.ts`, `server/src/lib/cron-validate.ts` (exports only), `server/src/lib/file-ignore.ts`, `server/src/db/startup-cleanup.ts` (all four in WC1's `shared:` commits: BN and the scanner use them).

## Review Focus

- **`docker stop` while a watcher batch is pending, a file is still being copied in, or a podcast cron is checking feeds.** Expected: `stop()` closes every watcher, clears the 10 s batch timer, the 3 s file-add polls, the 5 s ignore-removal timer and every cron task; the process exits inside 10 s with no handle left. Pinned in WC3 and WC4 (`stop leaves no timer` tests run in a child `bun` process that must exit on its own).
- **A large audiobook copied into a watched folder over minutes (mtime still changing).** Expected: one `watcher-scan` task, no scan until the file's mtime holds for 3 s and 10 s passed since the last event; a file still growing after 600 s is dropped with legacy's warning. Pinned in WC3 (`a growing file delays the batch`, `200 polls drop the file`).
- **A podcast episode downloading into a watched podcast folder.** Expected: no watcher scan for that folder while it downloads and for 5 s after `removeIgnoreDir`; the scanner skips the downloading file (`checkShouldIgnoreFilePath`). Pinned in WC3 (`ignored dir`, `5 s grace`, `downloading path`).
- **A cron expression in the DB that legacy's validator rejects** (a library `autoScanCronExpression` or a podcast `autoDownloadSchedule` written by an old version or by hand). Expected, as legacy: the podcast cron logs `Invalid auto download schedule cron expression` and is skipped; a library expression makes `schedule` throw, so `start()` rejects and the server does not start (legacy `Server.init` rejects the same way; row). Pinned in WC4.
- **A library deleted while it has a scan cron, or a podcast item removed while it is in a podcast cron.** Expected, as legacy: the library cron keeps firing and logs `[CronManager] Library not found for scan cron <id>` (legacy never calls `removeCronForLibrary` on delete; row in `porting/libraries.md`); the missing item is dropped from its cron with legacy's error, and the cron stops when empty. Pinned in WC4.

---

### Task WC1: Shared pieces: cron scheduler, file-ignore helpers, start-up cleanup

Three standalone `shared:` commits, pushed one by one so the coordinator can cherry-pick each at once: the scheduler (BN6 waits), `file-ignore` (SC1.3 waits), `startup-cleanup` (BN5 waits).

**Files:**
- Create: `server/src/lib/cron.ts`, `server/test/lib/cron.test.ts`, `server/src/lib/file-ignore.ts`, `server/test/lib/file-ignore.test.ts`, `server/src/db/startup-cleanup.ts`, `server/test/db/startup-cleanup.test.ts`, `contract/test/p3-startup-cleanup.test.ts` (P3-R21: the orphan steps against legacy), `server/porting/watcher-cron.md` (header and table only)
- Modify: `server/src/lib/cron-validate.ts` (export `convertExpression`; add and export `validatePattern`, the throwing form `cronValidate` already wraps; no behaviour change), `server/PORTING.md` (Conventions: one bullet "Cron schedules only through `lib/cron.ts` (`schedule`), stopped in the owning service's `stop()`")

**Interfaces:**
- Consumes: `cronValidate`, the existing private `convertExpression` and validation in `lib/cron-validate.ts` (Plan 2, keeps the P2-R6 range cap).
- Produces (`lib/cron.ts`), legacy `libs/nodeCron` `schedule` with no options, as every legacy caller uses it:
  ```ts
  export interface CronTask { start(): void; stop(): void }
  /** Legacy `cron.schedule(expression, func)`: validates (throws legacy's message), starts at once, checks every 1000 ms (timer from `setTimeout`, re-armed each check), runs `fn` when the current second matches and is later than the last run (no missed-run recovery). A throwing or rejecting `fn` is swallowed, as legacy's `Task` emits `task-failed` with no listener. */
  export function schedule(expression: string, fn: () => unknown): CronTask
  /** Legacy `TimeMatcher.match` without time zone: six fields after `convertExpression`, comma lists, local `getSeconds/Minutes/Hours/Date/Month+1/Day`. */
  export function cronMatches(expression: string, date: Date): boolean
  ```
  `stop()` clears the pending timer; `start()` after `stop()` resumes (legacy `ScheduledTask.start`). No global task registry (legacy `storage` / `getTasks` has no caller).
- Produces (`lib/cron-validate.ts`): `export function convertExpression(expression: string): string`, `export function validatePattern(expression: string): void` (throws legacy `pattern-validation.js` messages, e.g. `61 is a invalid expression for second`).
- Produces (`lib/file-ignore.ts`), used by WC3 and by the scanner (legacy `recurseFiles`), P3-R17:
  ```ts
  /** Legacy `fileUtils.shouldIgnoreFile` (`:151-177`): 'dotfile' | 'dotpath' | '@eaDir directory' | '<ext> file', or null. */
  export function shouldIgnoreFile(path: string): string | null
  /** Legacy `fileUtils.getFileMTimeMs` (`:94-101`): `stat` mtimeMs or 0; on error logs `[fileUtils] Failed to getFileMtimeMs` with the error and answers 0. */
  export function getFileMTimeMs(path: string): Promise<number>
  ```
- Produces (`db/startup-cleanup.ts`), legacy `Database.cleanDatabase` (every step but the short-session one, which stays Plan 2's `removeShortSessions`, P2-R11) and its two expiry helpers, with their logs (P3-R5, P3-R21); each in the house transaction idiom, `expiresAt` / `updatedAt` compared and written as Sequelize date strings like `services/users-auth/me.ts:28`. The six orphan steps (P3-R21) select with the joins legacy's `include` builds (media → item side carries the `mediaType` scope, `models/LibraryItem.js:820-836`; item → media and playlist item → media sides carry none, `models/PlaylistMediaItem.js:58-74`), delete one row at a time in legacy's order with legacy's warn line per row, and rely on the schema's `ON DELETE CASCADE` for child rows (`foreign_keys = ON`, as Sequelize sets it); each answers the number removed:
  ```ts
  /** `Database.js:681-692`: podcasts with no library item (`libraryItems.mediaId = podcasts.id AND mediaType = 'podcast'`); warn `Found podcast "<title>" with no libraryItem - removing it`. */
  export function removePodcastsWithNoLibraryItem(db: Db): Promise<number>
  /** `:694-705`: the same for books (`mediaType = 'book'`); warn `Found book "<title>" with no libraryItem - removing it`. */
  export function removeBooksWithNoLibraryItem(db: Db): Promise<number>
  /** `:707-727`: library items whose `mediaId` matches neither a book nor a podcast; warn `Found libraryItem "<id>" with no media - removing it`. */
  export function removeLibraryItemsWithNoMedia(db: Db): Promise<number>
  /** `:729-748`: playlist items whose `mediaItemId` matches neither a book nor a podcast episode; warn `Found playlistMediaItem with no book or podcastEpisode - removing it`. */
  export function removePlaylistMediaItemsWithNoMediaItem(db: Db): Promise<number>
  /** `:750-761`: collection books with no book; warn `Found collectionBook with no book - removing it`. */
  export function removeCollectionBooksWithNoBook(db: Db): Promise<number>
  /** `:763-775`: series with no `bookSeries` row; warn `Found series "<name>" with no books - removing it`. */
  export function removeEmptySeries(db: Db): Promise<number>
  /** `Database.js:789-810`: the duplicate query verbatim (same user and media item; keep the newest `updatedAt`, ties keep the lowest id); per row warn `Found duplicate mediaProgress for mediaItem "<mediaItemId>" - removing it`, then delete that id. Answers the count. */
  export function removeDuplicateMediaProgress(db: Db): Promise<number>
  /** `DELETE FROM sessions WHERE expiresAt < now`; logs info `[Database] Cleaned up <n> expired sessions` when n > 0; on error logs `[Database] Error cleaning up expired sessions: <message>` and resolves 0. */
  export function cleanupExpiredSessions(db: Db, now?: Date): Promise<number>
  /** `UPDATE apiKeys SET isActive = 0, updatedAt = now WHERE isActive = 1 AND expiresAt < now` (Sequelize bulk update bumps `updatedAt`); logs `[Database] Deactivated <n> expired api keys` when n > 0, errors as `[Database] Error deactivating expired api keys: <message>` and resolves 0. */
  export function deactivateExpiredApiKeys(db: Db, now?: Date): Promise<number>
  /** Every step above in legacy's order: the six orphan steps, then duplicates, sessions, API keys. Run by `CronService.start()` (WC4) and after a backup restore (BN5, which also calls `removeShortSessions`). Legacy runs the short-session step between the orphan steps and the duplicates; here it runs earlier (at `buildDeps`) and touches only `playbackSessions`, which no other step reads, so the result is the same. */
  export function runStartupCleanup(db: Db, now?: Date): Promise<void>
  ```

- [ ] **Step 1: Write the failing tests** in `server/test/lib/cron.test.ts`:
  - `cronMatches equals legacy TimeMatcher.match`: for the expressions `'30 0 * * *'`, `'0 * * * *'`, `'*/15 * * * *'`, `'0 0 1 1 *'`, `'0 12 * * mon-fri'`, `'5,10 */2 * * sun'` and every minute of one day plus 1 Jan, 29 Feb 2028 and a Sunday (with seconds 0 and 30), the result equals `new (require('../../../legacy/server/libs/nodeCron/time-matcher'))(expr).match(date)`.
  - `validatePattern throws legacy's message`: for `'61 * * * * *'`, `'* 60 * * *'`, `'* * * * * 8'`, `'x * * * *'` the thrown message equals the one legacy `pattern-validation.js` throws for the same input (an out-of-bounds range such as `0-4000000000` keeps the P2-R6 message instead; not in this list).
  - `schedule throws for an invalid expression` (message from `validatePattern`).
  - `schedule runs fn on a matching second and only once per second`: `'* * * * * *'`, wait 2.5 s → 2 or 3 runs, never two in the same second (record `Date.now()` floored to seconds).
  - `stop prevents further runs; start resumes`.
  - `a throwing fn and a rejecting fn are swallowed and the next second still runs` (no `unhandledRejection`: register a listener that fails the test).
  - `a stopped task leaves no timer`: spawn `bun -e` that schedules `'* * * * * *'`, stops it after 1.2 s, and must exit by itself within 3 s.
  `server/test/lib/file-ignore.test.ts`: `shouldIgnoreFile` equals legacy `require('../../../legacy/server/utils/fileUtils').shouldIgnoreFile` for `'/a/.hidden.mp3'`, `'/a/.dir/b.mp3'`, `'/a/@eaDir/b.jpg'`, `'/a/b.PART'`, `'/a/b.tempfile~'`, `'/a/b.mp3'`, `'/Author/Book/01.m4b'`; `getFileMTimeMs` answers a temp file's `statSync().mtimeMs` and `0` for a missing path (error line logged).
  `server/test/db/startup-cleanup.test.ts` (fixture DB via `makeApp({ fixture: true })`): two `mediaProgresses` rows for one user and item with different `updatedAt` → the older is deleted, the warn line names the `mediaItemId`; equal `updatedAt` → the higher id is deleted; the same item for two users → both kept. One expired and one live `sessions` row → `cleanupExpiredSessions` answers 1, deletes only the expired one, logs the info line; nothing expired → 0 and no log. One active expired API key, one inactive expired, one active live → `deactivateExpiredApiKeys` answers 1, only the first gets `isActive = 0` and a new `updatedAt` (Sequelize date string). A closed DB → each expiry function logs its error line and resolves. Orphan steps (P3-R21), one planted case each on a fixture copy: a `podcasts` row with no item (its `podcastEpisodes` go by cascade), a `books` row with no item (its `bookAuthors`, `bookSeries`, `collectionBooks` go by cascade), a `libraryItems` row whose `mediaId` matches nothing, a `playlistMediaItems` row whose `mediaItemId` matches nothing, a `collectionBooks` row whose `bookId` matches nothing (planted with `foreign_keys = OFF`), a `series` row with no `bookSeries` → each function answers 1, logs its warn line, and nothing else in the fixture is removed (full dump of every other row unchanged); a clean fixture → every step answers 0, no log. `runStartupCleanup` runs the nine steps in legacy's order (log order checked).
  `contract/test/p3-startup-cleanup.test.ts` (P3-R21, legacy's result as the oracle), `describe.skipIf(!legacyBuilt)` like `servers.test.ts`: `startServers({ only: 'legacy', area: 'startup-cleanup', onStep })` plants the six orphans into `<dirs.configDir>/absdatabase.sqlite` when `onStep` gets `prepare:legacy` (SH5's `dirs` argument); once legacy is healthy (its `cleanDatabase` has run), stop it and dump `podcasts`, `podcastEpisodes`, `books`, `bookAuthors`, `bookSeries`, `libraryItems`, `playlistMediaItems`, `collectionBooks`, `series` (`SELECT * ORDER BY rowid`, JSON). Plant the same orphans into a second copy of the fixture DB, run `runStartupCleanup` from `../../server/src/db/startup-cleanup.ts` on it (DB opened with `new Database(path)` plus `PRAGMA foreign_keys = ON`, as `db/sqlite.ts` does, then `createDb` from `server/src/db`; `contract/tsconfig.json` extends the server's, so the import type-checks), dump the same tables → equal; legacy's log holds the six warn lines in the order `runStartupCleanup` logged them. Runs in CI's `test` job ("Contract harness tests"), as P3-R12.
- [ ] **Step 2: Run** `cd server && bun test test/lib/cron.test.ts test/lib/file-ignore.test.ts test/db/startup-cleanup.test.ts` and `cd contract && bun test test/p3-startup-cleanup.test.ts` → FAIL (modules missing).
- [ ] **Step 3: Implement** `lib/cron.ts` (a line-for-line port of `scheduled-task.js`, `scheduler.js`, `task.js`, `time-matcher.js` without the time-zone branch; `process.hrtime` may become `performance.now()`) and the two exports in `cron-validate.ts`. Header comment names the legacy source and its ISC licence, like `cron-validate.ts`. Then `lib/file-ignore.ts` and `db/startup-cleanup.ts`.
- [ ] **Step 4: Run** `cd server && bun test test/lib test/db` → PASS (the existing `cronValidate` tests stay green); `cd contract && bun test test/p3-startup-cleanup.test.ts` → PASS (not skipped: legacy is built locally).
- [ ] **Step 5: Porting file.** Create `server/porting/watcher-cron.md` with the house header and table (copy the shape of `server/porting/libraries.md`), no rows yet.
- [ ] **Step 6: Commit and push three standalone commits**, each cherry-picked onto `feat/modernize-stack` at once: `shared: cron scheduler ported from legacy node-cron` (`lib/cron.ts`, `cron-validate.ts`, the test, the PORTING bullet, `server/porting/watcher-cron.md`), `shared: shouldIgnoreFile and getFileMTimeMs from legacy fileUtils` (`lib/file-ignore.ts` and its test), `shared: start-up DB cleanup from legacy cleanDatabase (P3-R5, P3-R21)` (`db/startup-cleanup.ts`, its unit test, `contract/test/p3-startup-cleanup.test.ts`). Tell the coordinator each hash (SC1.3, BN5, BN6 wait for them).

### Task WC2: Watcher library

> **Plan note (2026-12-23, P3-R23):** besides `constants.js`, `ripstat/index.js` and `ripstat/consts.js` are changed for Bun. The test `a dotfile fires nothing` was wrong about legacy: the library reports dotfiles.

**Files:**
- Create: `server/src/lib/watcher/**` (copy of `legacy/server/libs/watcher/**`), `server/src/lib/watcher/index.d.ts`, `server/test/lib/watcher.test.ts`
- Modify: `server/porting/watcher-cron.md` (rows below), `server/tsconfig.json` only if the copied `.js` must be excluded from type checking

**Interfaces:**
- Produces (`lib/watcher/`): legacy's `watcher` 2.3.1 build, copied unchanged except `constants.js`: `PLATFORM` stays, `IS_LINUX = true`, `IS_MAC = false`, `IS_WINDOWS = false`, `HAS_NATIVE_RECURSION = false` (one comment: Linux Docker is the only target). Its `LICENSE` is kept. `index.d.ts` types only what WC3 uses:
  ```ts
  export interface WatcherOptions { ignored?: RegExp; renameDetection?: boolean; renameTimeout?: number; recursive?: boolean; ignoreInitial?: boolean; persistent?: boolean }
  export default class Watcher {
    constructor(paths: string[], options: WatcherOptions)
    on(event: 'add' | 'change' | 'unlink', fn: (path: string) => void): this
    on(event: 'rename', fn: (path: string, pathNext: string) => void): this
    on(event: 'error', fn: (error: unknown) => void): this
    on(event: 'ready' | 'close', fn: () => void): this
    close(): void
  }
  ```

- [ ] **Step 1: Write the failing tests.** `server/test/lib/watcher.test.ts` (real FS, temp dir with a subfolder, legacy's options from `Watcher.js:64-71`):
  - `add fires for a new file in a subfolder` (path absolute); `unlink fires for a removed file`; `rename fires (from, to) for a renamed file within 2 s`; `a dotfile fires nothing`; `ignoreInitial: an existing file fires nothing`; `a folder created after start is watched` (file added inside it fires `add`).
  - `close stops events and leaves no handle`: a child `bun -e` that starts a watcher, closes it, and must exit within 3 s.
- [ ] **Step 2: Run** `cd server && bun test test/lib/watcher.test.ts` → FAIL.
- [ ] **Step 3: Copy** `cp -R legacy/server/libs/watcher server/src/lib/watcher` (no edits but `constants.js`), write `index.d.ts`.
- [ ] **Step 4: Run** the test file → PASS; `scripts/check-no-macos.sh` → clean. If a watcher test fails under Bun and the cause is in the library (not the test), stop: try `watcher@2.3.1` from npm under Bun with the same test; still failing → record a Plan 3 ruling proposal (`P3-R<n>: watcher swapped to <lib> — failing test <name>`) in the report and wait for the coordinator.
- [ ] **Step 5: Rows** in `server/porting/watcher-cron.md`: "Vendored watcher: platform constants fixed to Linux (`HAS_NATIVE_RECURSION = false`); legacy took the same branch on Linux, so behaviour on the deploy target is unchanged."
- [ ] **Step 6: Commit** `feat(server): vendor legacy watcher library for Bun`.

### Task WC3: Watcher service (`WatcherPort`)

**Files:**
- Create: `server/src/watcher-cron/watcher-service.ts`, `server/test/watcher-cron/watcher-service.test.ts`, `contract/sockets/watcher-cron.ts`, `contract/cases/pending/plan3/watcher-cron-needs-scanner.ts`
- Modify: `server/src/ports/real.ts` (the `watcher` port line and the `watcher` slot line), `server/porting/watcher-cron.md`

**Interfaces:**
- Consumes: `PortContext` (SH1); `ctx.libraries.getAllWithFolders()`; `ctx.settings.serverSettings.scannerDisableWatcher`; `ctx.ports().tasks.createAndAddTask` / `taskFinished` (SH1); `ctx.ports().scan.scanFilesChanged(updates, task)` (SH1, SC2 implements); `PendingFileUpdate`, `TaskHandle` (`ports.ts`); `Watcher` (`lib/watcher`, WC2), `shouldIgnoreFile`, `getFileMTimeMs` (`lib/file-ignore.ts`, WC1); `isSameOrSubPath` (`lib/upload-path.ts`); `LibraryWithFolders` (`services/libraries.ts`, folders are `folders`, legacy `libraryFolders`).
- Produces:
  ```ts
  type CreateWatcher = (paths: string[], options: WatcherOptions) => Watcher
  export class WatcherService implements WatcherPort, BackgroundService {
    constructor(ctx: PortContext, createWatcher?: CreateWatcher)   // default: new Watcher(paths, options)
    /** Legacy timings as fields so tests can shorten them: batch delay `Watcher.pendingDelay`, and the two literals of `waitForFileToAdd` / `removeIgnoreDir`. */
    pendingDelay: number        // 10000
    fileAddPollMs: number       // 3000
    ignoreRemovalDelayMs: number // 5000
    /** `Server.init`: `scannerDisableWatcher` → logs info `[Server] Watcher is disabled` and sets `disabled`; else `initWatcher(await ctx.libraries.getAllWithFolders())`. */
    start(): Promise<void>
    /** Legacy `close()` plus clearing every timer this service armed. */
    stop(): Promise<void>
    // WatcherPort (all members, legacy `Watcher.js` semantics and log lines):
    // addLibrary, updateLibrary, removeLibrary, onFileAdded, onFileRemoved, onFileRename,
    // addIgnoreDir, removeIgnoreDir, ignoreDownloadingPath, unignoreDownloadingPath, checkShouldIgnoreFilePath
  }
  ```
  The `scanFilesChanged` emit becomes `void ctx.ports().scan.scanFilesChanged(updates, task)` (legacy does not await `LibraryScanner.scanFilesChanged`; a rejection reaches the process `unhandledRejection` handler as in legacy). The task is `createAndAddTask('watcher-scan', { text: \`Scanning file changes in "${name}"\`, key: 'MessageTaskScanningFileChanges', subs: [name] }, null, true, { libraryId, libraryName: name })`; "no files" finishes it with `{ text: 'No files to scan', key: 'MessageTaskNoFilesToScan' }` then `taskFinished`.

- [ ] **Step 1: Write the failing tests** in `server/test/watcher-cron/watcher-service.test.ts`, with `recordingPorts()` (SH1) in a `PortContext` stub, a fake `createWatcher` that returns an `EventEmitter` with `close()` (records paths and options), and `pendingDelay = 50`, `fileAddPollMs = 20`, `ignoreRemovalDelayMs = 30`; libraries are plain `LibraryWithFolders` objects with two folders under a temp dir:
  - `start builds one watcher per library without disableWatcher, with legacy's options` (`ignored` source `(^|[\/\\])\..`, `renameDetection: true`, `renameTimeout: 2000`, `recursive: true`, `ignoreInitial: true`, `persistent: true`) and logs `[Watcher] Initializing watcher for "<name>".`.
  - `start with scannerDisableWatcher logs [Server] Watcher is disabled, builds none; addLibrary, updateLibrary, removeLibrary then do nothing`.
  - `addLibrary twice warns [Watcher] Already watching library`; `updateLibrary with disableWatcher closes and drops it`; `updateLibrary with a changed folder list rebuilds the watcher; a name-only change keeps it and renames`; `updateLibrary of an unwatched library without disableWatcher builds it`; `removeLibrary of an unwatched library logs [Watcher] Library watcher not found for "<name>"`.
  - `a watcher add event queues {path, relPath, folderId, libraryId, type:'added'} in that key order, creates one watcher-scan task with legacy's title, key, subs and data, and after pendingDelay calls scan.scanFilesChanged(updates, task)`; `unlink → type 'deleted'; rename → pathTo with type 'renamed'`; `the same path twice is queued once`; `a second event before the delay resets the timer and joins the same batch and task`.
  - `relPath keeps the leading slash` (`'/Author/Book/01.mp3'`, as legacy's `path.replace(folderPath, '')`); `a path under no folder logs [Watcher] New file folder not found in library "<name>" with path "<path>" and queues nothing`; `an unknown library id logs [Watcher] Invalid library id from watcher <id>`; `a .part file is ignored with [Watcher] Ignoring .part file - "<relPath>"` (debug).
  - `a growing file delays the batch`: write a temp file, append to it at 10 ms intervals for 100 ms; `scanFilesChanged` is called once, after the last append + `fileAddPollMs` + `pendingDelay`.
  - `200 polls drop the file`: stub `getFileMTimeMs` (module mock) to answer a new value each call; after 200 polls the warning `[Watcher] Waiting to add file at "<path>" timeout (loop 200) - bailing` is logged, the update is dropped, and the batch finishes the task with `No files to scan` / `MessageTaskNoFilesToScan` and calls `tasks.taskFinished`.
  - `ignored dir`: `addIgnoreDir('/x/pod/')` → events under `/x/pod` queue nothing; `removeIgnoreDir('/x/pod')` → still ignored until `ignoreRemovalDelayMs`, then queued again; `addIgnoreDir` during the grace cancels the removal; `removeIgnoreDir` of a path not ignored logs debug `[Watcher] removeIgnoreDir: Path is not being ignored "<path>"`.
  - `downloading path`: `ignoreDownloadingPath(p)` → `checkShouldIgnoreFilePath(p)` true; `unignoreDownloadingPath(p)` → false; a pending update's path → true.
  - `the route path works without a watcher event`: `onFileAdded(libraryId, path)` queues like a watcher `add` (it is what `POST /api/watcher/update` calls).
  - `stop closes every watcher and leaves no timer`: a child `bun` script builds the service with the real `Watcher` on a temp dir, triggers an add, calls `stop()` before the batch fires, and must exit by itself within 3 s.
- [ ] **Step 2: Run** `cd server && bun test test/watcher-cron/watcher-service.test.ts` → FAIL.
- [ ] **Step 3: Implement** `WatcherService` as a line-for-line port of `Watcher.js` (same method names, private where legacy's are internal; `waitForFileToAdd` keeps its unawaited recursion and the `loop >= 200` cap; timers stored so `stop()` clears them: the batch timeout, the ignore-removal timeout, and a `Set` of file-add poll timeouts).
- [ ] **Step 4: Wire** in `server/src/ports/real.ts`: the `watcher` port line becomes the `WatcherService` instance and the `watcher` slot the same instance; keep the `// watcher: WC replaces` comment lines.
- [ ] **Step 5: Socket contract case.** In `contract/sockets/watcher-cron.ts`: `sockets: watcher update queues a watcher-scan task` — `mutates: true` (legacy's batch scans after 10 s, so it needs its own pair), client `a` as `admin`, `record: { a: ['task_started'] }`, steps `connect a`, `waitFor a init`, `http POST /api/watcher/update` with body `{ libraryId: <books id, read from the fixture DB as contract/cases/misc.ts does>, path: '{{media}}/<a path inside the books library folder that does not exist>.mp3', type: 'add' }`, `waitFor a task_started`; `allow` the task `id` and `startedAt` (random per server, reason comments). Before writing it, read the fixture library folder path from `contract/fixtures/data/config/absdatabase.sqlite` (`libraryFolders.path`) so the path is inside it.
- [ ] **Step 6: Pending socket case** (needs SC2's `scanFilesChanged`): in `contract/cases/pending/plan3/watcher-cron-needs-scanner.ts` export `socketCases: SocketCase[]` with `sockets: watcher batch scans and finishes the task` — same steps plus `waitFor a task_finished` with `timeoutMs: 20000`, `record: { a: ['task_started', 'task_finished', 'item_added', 'item_updated', 'items_added', 'items_updated'] }`, same `allow` plus `finishedAt`. Header comment: "Needs `LibraryScanPort.scanFilesChanged` (SC2); task C moves it to `contract/sockets/`."
- [ ] **Step 7: Run** `cd server && bun test` → PASS; `bun contract/src/run.ts --case 'sockets: watcher'` → match; `bun contract/src/run.ts --case 'misc: watcher'` → match (the three Plan 2 HTTP cases still answer as legacy with the real watcher).
- [ ] **Step 8: Rows** in `server/porting/watcher-cron.md`: "`scannerDisableWatcher` is read once at start (legacy `Server.init`); changing it needs a restart" (legacy behaviour, recorded so nobody "fixes" it); "`stop()` clears the batch, file-add and ignore-removal timers (legacy left them to process exit); no visible difference".
- [ ] **Step 9: Commit** `feat(server): watcher service on the watcher port`

### Task WC4: Cron service (`CronPort`), nightly cleanup, start-up cleanup

**Files:**
- Create: `server/src/watcher-cron/cron-service.ts`, `server/test/watcher-cron/cron-service.test.ts`
- Modify: `server/src/ports/real.ts` (the `cron` port line and the `cron` slot line), `server/porting/watcher-cron.md`

**Interfaces:**
- Consumes: `schedule`, `CronTask` (WC1); `runStartupCleanup`, `cleanupExpiredSessions`, `deactivateExpiredApiKeys` (`db/startup-cleanup.ts`, WC1); `cronValidate` (`lib/cron-validate.ts`); `PortContext` (SH1); `ctx.libraries.getAllWithFolders()` / `findByIdWithFolders(id)`; `ctx.libraryItems.getExpandedById(id)`; `ctx.ports().scan.scan(library, false)`; `ctx.ports().podcastDownloads.runEpisodeCheck(item)` (SH1, PD implements; keeps A6.3 ruling (a) inside PD); `ctx.ports().backups.updateCronSchedule()` (SH1, BN implements); `ctx.deps().shares.closeStaleOpenShareSessions()` (sync); `ctx.deps().areas.playback.playbackSessions.closeStaleOpenSessions()`; schema `podcasts`, `libraryItems`, `sessions`, `apiKeys`.
- Produces (`cron-service.ts`):
  ```ts
  type Scheduler = { schedule(expression: string, fn: () => unknown): CronTask; validate(expression: string): boolean }
  export class CronService implements CronPort, BackgroundService {
    constructor(ctx: PortContext, scheduler?: Scheduler)   // default { schedule, validate: cronValidate }
    /** `runStartupCleanup(ctx.db)` once (P3-R5: legacy runs it in `Database.init`, before `CronManager.init`), then legacy `init(libraries)`: the nightly cron, library scan crons, then podcast crons. */
    start(): Promise<void>
    /** Stops every cron task this service scheduled (legacy never stopped them; process exit did). */
    stop(): Promise<void>
    /** The `30 0 * * *` callback (`CronManager.js:43-49`, P3-R4): debug log, shares sweep, then awaited playback sweep, `cleanupExpiredSessions`, `deactivateExpiredApiKeys` (no duplicate-progress removal: legacy runs that only at start). */
    runOpenSessionCleanup(): Promise<void>
    // CronPort: updateLibraryScanCron, removeCronForLibrary, checkUpdatePodcastCron (legacy semantics and logs, CronManager.js:56-254)
    /** Plan 2 routes call this where legacy calls `backupManager.updateCronSchedule()` (`MiscController.js:212`): delegates to `ctx.ports().backups.updateCronSchedule()`. */
    updateBackupCronSchedule(): void
    /** P3-R20 (BN5 calls it after a restore): stops and drops every library scan cron and podcast cron, empties `podcastCronExpressionsExecuting`, then schedules them again from the DB exactly as `start()` does after the nightly cron (same queries, logs and P3-R7 join). The nightly cron is kept; the start-up cleanup is not run (BN5 runs it first). */
    reload(): Promise<void>
  }
  ```
  Podcast crons query: podcasts with `autoDownloadEpisodes = 1` and `autoDownloadSchedule IS NOT NULL`, inner-joined to `libraryItems` on `mediaId` for the item id (a podcast with no library item is skipped, P3-R7), grouped by expression in first-seen order (legacy `findAll` order, by podcast rowid).

- [ ] **Step 1: Write the failing tests** in `server/test/watcher-cron/cron-service.test.ts`, with a fake scheduler (records `{ expression, fn, stopped }`, `validate` = `cronValidate`), `recordingPorts()` and stubbed `deps().shares` / `deps().areas.playback.playbackSessions`:
  - `start runs the start-up cleanup once before scheduling anything`: fixture DB copy with one duplicate `mediaProgresses` pair, one expired `sessions` row and one active expired API key → after `start()` the three are cleaned (legacy's three log lines, in legacy's order) and the cleanup's last log line comes before the first scheduler call; a second `start()` after `stop()` runs it again (one call per start).
  - `start schedules '30 0 * * *' first, then one cron per library with autoScanCronExpression, then the podcast crons`.
  - `a podcast row with no library item is removed by the start-up cleanup before the crons start` (P3-R21, P3-R7): insert a `podcasts` row with `autoDownloadEpisodes: 1, autoDownloadSchedule: '0 * * * *'` and no `libraryItems` row → `start()` resolves, legacy's `Found podcast "<title>" with no libraryItem - removing it` warn is logged, the row is gone, no cron for it. With `runStartupCleanup` stubbed out (module mock) the same row is skipped by the inner join and nothing is logged for it (P3-R7 guard).
  - `runOpenSessionCleanup calls closeStaleOpenShareSessions, then awaits closeStaleOpenSessions, then deletes the expired sessions rows and deactivates the expired API keys, in that order` (P3-R4: stubs record the first two; DB rows and log lines show the last two).
  - `a library cron firing re-reads the library and calls scan.scan(library, false) without awaiting it`; `a library deleted since logs [CronManager] Library not found for scan cron <id>` and calls nothing.
  - `updateLibraryScanCron`: no expression + existing → stopped and removed; new expression + none → started; changed expression → old stopped, new started; same expression → nothing.
  - `removeCronForLibrary drops the entry without stopping its task` (legacy bug; row).
  - `start groups podcasts by schedule`: fixture DB with the podcast item set to `autoDownloadEpisodes: 1, autoDownloadSchedule: '0 * * * *'` → one cron for `[itemId]` and the debug lines `Found 1 podcast episode schedules to start`, `Scheduling podcast episode check cron "0 * * * *" for 1 item(s)`.
  - `an invalid podcast schedule logs Invalid auto download schedule cron expression "<expr>" - not starting podcast episode check cron and schedules nothing`; `an invalid library expression makes start reject with validatePattern's message` (legacy `Server.init` rejects too; row).
  - `a podcast cron firing calls podcastDownloads.runEpisodeCheck per item; false drops the item; the last item dropped stops and removes the cron with [CronManager] Stopping & removing podcast episode cron for <expr>`; `a missing item logs Library item <id> not found for episode check cron <expr> and is dropped`.
  - `a podcast cron firing while the same expression still runs warns Podcast cron "<expr>" is already executing and does not run`.
  - `after a cron is removed because it emptied, a new cron with the same expression never runs` (legacy leaves the expression in `podcastCronExpressionsExecuting`; row).
  - `checkUpdatePodcastCron` moves the item from its old cron (removing the cron when empty) and adds it to the cron with its schedule (info `Added podcast "<title>" to auto dl episode cron "<expr>"`) or starts a new one; an item with `autoDownloadEpisodes` false is only removed.
  - `updateBackupCronSchedule calls backups.updateCronSchedule`.
  - `reload drops crons of libraries and podcasts that no longer exist and schedules the ones that do` (P3-R20): after `start()` with two libraries with `autoScanCronExpression` and the fixture podcast item on `'0 * * * *'`, delete one library and the podcast item's `libraryItems` row (and its podcast) from the DB, add a third library with an expression, then `reload()` → the fake scheduler shows the two old library tasks and the podcast task stopped, one task for each existing library (the kept one and the new one), no podcast cron, the nightly task neither stopped nor rescheduled, `podcastCronExpressionsExecuting` empty; no start-up cleanup log line (it is not run). `reload` twice in a row leaves exactly one task per existing library.
  - `stop stops every scheduled task`, and with the real `schedule`: a child `bun` script that starts the service on the fixture DB copy and stops it must exit by itself within 3 s.
- [ ] **Step 2: Run** `cd server && bun test test/watcher-cron` → FAIL.
- [ ] **Step 3: Implement** `CronService` as a line-for-line port of `CronManager.js` (with `runStartupCleanup` first in `start()`) (same field names `libraryScanCrons`, `podcastCrons`, `podcastCronExpressionsExecuting`; `executePodcastCron` keeps its early return before clearing the executing list).
- [ ] **Step 4: Wire** in `server/src/ports/real.ts`: the `cron` port line and the `cron` slot become the `CronService` instance; keep the comment lines.
- [ ] **Step 5: Run** `cd server && bun test` → PASS; `bun contract/src/run.ts` → all cases match (`misc: validate cron …` and the library/podcast update cases still match: they now reach the real `CronService`).
- [ ] **Step 6: Rows** in `server/porting/watcher-cron.md`: `removeCronForLibrary` does not stop the task (only `updateLibraryScanCron` stops it first); an emptied podcast cron leaves its expression marked executing, so a later cron on the same expression never runs; an invalid library cron expression in the DB stops start-up (legacy too); cron tasks are stopped in `stop()` (no visible difference); an orphan podcast row (no library item) is removed by the start-up cleanup before the crons start, as legacy (P3-R21); the inner join that would skip one anyway is a guard with no visible effect (P3-R7); the start-up cleanup runs in `CronService.start()` (P3-R5; legacy runs it in `Database.init`, before the cron is built; nothing observable in between); `reload()` rebuilds the library scan and podcast crons after a backup restore (P3-R20; legacy kept the old crons until restart: crons of removed libraries kept firing and logged `Library not found for scan cron`, podcasts added by the restore got no cron).
- [ ] **Step 7: Commit** `feat(server): cron service on the cron port with the nightly and start-up cleanups and restore reload`

---

## Self-review notes

- Index carries for WC, each in one task: the nightly `30 0 * * *` cron with its four jobs (P3-R4, WC4 `runOpenSessionCleanup`; the two DB functions from WC1); the start-up cleanup (P3-R5, P3-R21: functions and the legacy comparison test WC1, run in WC4 `start()`); the orphan podcast guard (P3-R7, WC4); `CronPort.reload` (P3-R20, WC4; SH1 adds the member); podcast cron through `ports.podcastDownloads.runEpisodeCheck` (WC4; A6.3 (a) stays PD's); `removeCronForLibrary` uncalled on delete (WC4 test and Review Focus, row already in `porting/libraries.md`); `scannerDisableWatcher` at start (WC3 `start`).
- WC1 is three `shared:` commits other areas wait on (cron: BN6; file-ignore: SC1.3; start-up cleanup: BN5), so they merge it without waiting for WC2–WC4 (P3-R17 makes WC1 the only owner of `shouldIgnoreFile`).
- No npm pin: both libraries are legacy's vendored code (Global Constraint: try legacy's choice first). A swap only after WC2 step 5 fails, as a ruling.
- Port signatures unchanged; all P3-R1 `WatcherPort` members are implemented in WC3; the P3-R20 `CronPort.reload` member in WC4.
