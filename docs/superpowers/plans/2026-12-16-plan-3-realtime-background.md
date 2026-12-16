# Plan 3: Realtime and Background Work Implementation Plan (index)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The 11 Plan 3 ports in `server/src/ports.ts` become real services, so the Bun server scans, watches, schedules, downloads, transcodes, backs up, notifies and talks over Socket.IO as legacy does, proven by the HTTP contract suite, a new socket contract suite and cross-restore of backups.

**Architecture:** One shared wave first (`-shared.md`: Socket.IO service = `RealtimePort`, task service = `TaskPort`, one ffmpeg/ffprobe runner and the prober, the socket contract harness, the background start/stop seam and the port additions every area needs). Then five areas on sub-branches, each replacing its ports' no-op entries with service classes built in the composition root and passed by constructor (spec §5.2). Areas reach each other only through `deps.ports` and `deps.areas`, read at call time, never at construction. A close-out task moves the last pending cases live, fixes the start-up order and reviews the whole branch.

**Tech Stack:** Bun 1.4.5, TypeScript (strict), Hono `^4.13.23`, Drizzle on `bun:sqlite`, `bun test`, the `contract/` harness. New pins (checked with `bun info` on 2026-12-16; `npm` is not installed on the planning machine, `bun info` reads the same registry): `socket.io@4.8.4` and `@socket.io/bun-engine@0.1.2` (server, SH2; the spike ran exactly these; legacy's lock resolves `socket.io@4.7.4`, same Engine.IO v4 protocol and defaults, and the socket contract suite proves the wire behaviour), `socket.io-client@4.8.4` (contract dev dependency, SH5; the React client already pins it). Libraries an area needs (watcher, cron, zip, mail) are pinned by the first task that needs them, after trying legacy's choice under Bun (see Global Constraints).

**Spec:** `docs/superpowers/specs/2026-12-07-stack-modernization-design.md` (§3 Socket.IO facts, §5.2 Realtime and Background work, §5.6 Socket contract and Rollback check, §8.2 and §8.8). Roadmap row 3 and "Carried from Plan 2" / "Carried from Plan 4": `docs/superpowers/plans/2026-12-07-modernization-roadmap.md`. Rulings that bind this plan: `docs/superpowers/plans/2026-12-08-plan-2-rulings.md` (P2-R8, P2-R40, A6.3 (a)/(b), A7.3 (5), A8.4). House rules: `server/PORTING.md`, `contract/README.md`.

**Files of this plan:**
- This index: Global Constraints, Review Focus, area table, branches and merges, shared-file owners, pending contract files, Plan 3 rulings, close-out task C.
- `2026-12-16-plan-3-shared.md`: tasks SH1–SH5 (merge first).
- One file per area (written by the area planners after the shared Interfaces are pushed): `-scanner.md`, `-watcher-cron.md`, `-podcasts.md`, `-media-tools.md`, `-backups-notify.md`.

## Global Constraints

- Everything in Plan 1's and Plan 2's Global Constraints still holds: version `2.39.0`; env names unchanged; **no schema changes**; Sequelize date strings, `0/1` booleans, JSON as TEXT; legacy wins over this plan when they disagree (and the plan gets a note); logging only through `lib/logger.ts`, no `console.*` in `server/src`; one transaction idiom `db.transaction(fn, { behavior: 'immediate' })`; nothing but `config.ts` reads `process.env`.
- Linux Docker is the only deploy target: no macOS-specific code; paths come from env/config. `scripts/check-no-macos.sh` stays green.
- Never put credentials in URLs. Sockets authenticate with the `auth` event payload, as legacy does (spec §3); no token in the socket URL or query.
- HTTP API and socket protocol stay compatible with the current mobile apps and the legacy client: legacy's event names, payload keys in legacy's order, both socket mount paths (`/socket.io/` and `${ROUTER_BASE_PATH}/socket.io/`), both transports, Socket.IO 4 protocol (Engine.IO v4).
- No new behaviour: no extra events, fields, log lines or status codes. A legacy bug is ported as is and gets a row in the area's porting file (`server/porting/<area>.md`), unless it is a security bug: then it is fixed, gets a row, and a test or contract case pins the fixed behaviour (Plan 2 owner decision 2).
- Every review finding gets fixed, Minors and Nits included.
- Owner-only: merging to `master`, force-push, tags, releases, GHCR visibility. Workers push their sub-branch with a plain `git push`; the coordinator merges sub-branches into `feat/modernize-stack`.
- Workers avoid `rm` (each one waits for owner approval): use `git mv`, `git rm`, scratch dirs, or `fs.rm` inside test code.
- ffmpeg and ffprobe run through `Bun.spawn` with an argument array (never a shell string), through the SH3 runner only. The bundled `libs/fluentFfmpeg` is not ported. Binary paths come from `FFMPEG_PATH` / `FFPROBE_PATH` or `PATH` (legacy `BinaryManager` path lookup only; no downloads, the Docker image ships ffmpeg).
- Watcher, cron, zip and mail libraries: the first task that needs one tries legacy's choice under Bun (`legacy/server/libs/<name>` ported to TypeScript, or `nodemailer` at the version `legacy/package-lock.json` resolves) and swaps only if it fails under Bun; a swap is a recorded Plan 3 ruling with the failing test as evidence. Check versions with `bun info <pkg> version` and Context7.
- Services are classes built in the composition root and passed by constructor (spec §5.2). **Constructors do no I/O and start no timers, watchers or processes**; long-running work starts in `start()` and ends in `stop()`, both called from the SH4 background seam, so `buildDeps` in tests never starts a cron job, a watcher or a socket server.
- A service never imports `app.ts` or `http/` (PORTING); the only HTTP-facing Plan 3 code is the socket mount (SH2) and the routes Plan 2 already wrote.
- Port signatures used by Plan 2 routes are fixed: change one only with a recorded Plan 3 ruling and the route change in the same task. Adding a member to a port is a ruling too (listed below); its no-op and recording entries land in the same commit.
- Every background child process and timer is owned by a service that kills or clears it in `stop()`; shutdown stays inside `SHUTDOWN_TIMEOUT_MS` (10 s, `server/src/index.ts`).

## Review Focus

- **Server stops (SIGTERM from `docker stop`) while a scan, a transcode, an m4b encode, an episode download or a backup runs.** Expected: every ffmpeg child is killed, no orphan process, timers cleared, the process exits 0 inside 10 s; half-written outputs are left or cleaned exactly as legacy leaves them; the next start cleans HLS leftovers (`removeOrphanStreams`). Pinned in SH3 (runner kills its children on `AbortSignal` and in `killAll()`), SH4 (stop order test with fake services), and each area's `stop()` test.
- **Mobile app on a reverse proxy at the base path, falling back to long polling, reconnecting after a network drop.** Expected: both mount paths × both transports work, CORS `origin: '*'` like legacy, ping/pong timings are Socket.IO 4.8 defaults (legacy sets none), a reconnecting socket that sends `auth` again gets `init` again and admins get one `user_online` per auth, as in legacy. Pinned in SH2 unit tests and SH5 socket contract cases (path × transport matrix, re-auth).
- **File names with quotes, apostrophes, unicode, spaces, a leading `-` or `#`, and very long paths**, reaching ffmpeg arguments, concat files and ffmetadata. Expected: the same escaping as legacy (`escapeSingleQuotes`, `escapeFFMetadataValue`), never a shell, an input path that starts with `-` cannot become an option. Pinned in SH3 (runner test with `-evil.mp3` and `it's ü #1.mp3`), media-tools and podcasts argument-list tests.
- **A library of thousands of items scanned while users browse.** Expected: the same `items_added` / `items_updated` batching and `scan_complete` payload as legacy, `isScanning` true for the whole scan, cancel through the socket `cancel_scan` (admin only) honoured between items, HTTP stays responsive (scan work yields). Pinned in scanner (event batching unit test, cancel test) and SH5 (`cancel_scan` from a non-admin is ignored).
- **Restoring a backup:** one made by legacy 2.38 on the new server, one made by the new server on legacy 2.38 (spec §8.8), one from a schema older than v2.35.0 (refused, spec §8.2), and an uploaded backup whose file name or zip entries try path traversal. Expected: the first two restore, the third answers legacy's error text, the fourth never writes outside the backup folder. Pinned in backups-notify (cross-restore test, traversal contract case `backups: upload with a traversal name`, zip-slip unit test).

## Plan 3 rulings

Recorded here when made; the coordinator appends rulings made during execution (`P3-R<n>: ruling — reason — cost if wrong`).

- **P3-R1 (port additions, planning):** Plan 2's ports cover what Plan 2 routes call. The cross-area calls inside legacy's background code also go through `deps.ports`, so these members are added in SH1 (with no-op and recording entries; no Plan 2 route changes): `TaskPort.createTask`, `addTask`, `createAndEmitFailedTask`, `useQueuedEmbedMetadata`; `TaskHandle.id`, `action`, `toJSON()`; `LibraryScanPort.setCancelLibraryScan`, `scanFilesChanged`; `WatcherPort.addIgnoreDir`, `removeIgnoreDir`, `ignoreDownloadingPath`, `unignoreDownloadingPath`, `checkShouldIgnoreFilePath`; `PodcastDownloadPort.runEpisodeCheck`; `BackupPort.updateCronSchedule`; `NotificationPort.onPodcastEpisodeDownloaded`, `onBackupCompleted`, `onBackupFailed`, `onRSSFeedFailed`, `onRSSFeedDisabled`. Exact signatures: `-shared.md` SH1. — Reason: legacy managers call each other directly; ports keep areas independent and testable with recording ports. — Cost if wrong: one more port member added later by a ruling.
- **P3-R2 (cover search over sockets):** legacy `search_covers` / `cancel_cover_search` (`SocketAuthority.js:197-202`, `CoverSearchManager.js`) are socket events, so SH2 ports them with the socket service, using A7's `BookFinder` / `PodcastFinder` from `deps.areas.metadata`. — Cost if wrong: none (no area owns `CoverSearchManager`).
- **P3-R3 (cover extraction):** legacy `ffmpegHelpers.extractCoverArt` is used by the scanner's `CoverManager.saveEmbeddedCoverArt`; it is in SH3 with the runner, so the scanner (the first area) does not wait on media-tools. `CoverManager.saveEmbeddedCoverArt` / `saveEbookCoverArt` themselves are the scanner's (not ported in Plan 2).

## Areas

| Area | File | Ports | Legacy files (owned) | Workers | Depends on |
|---|---|---|---|---|---|
| SH Shared | `2026-12-16-plan-3-shared.md` | `RealtimePort`, `TaskPort` (+ P3-R1 additions to all ports, their no-op and recording entries) | `SocketAuthority.js`, `managers/CoverSearchManager.js`, `managers/TaskManager.js`, `objects/Task.js`, `utils/prober.js`, `scanner/MediaProbeData.js`, `utils/ffmpegHelpers.js` (`extractCoverArt` and the process running), `managers/BinaryManager.js` (path lookup only), `Server.js` (socket and background start/stop) | 1 | Plan 2 head |
| SC Scanner | `2026-12-16-plan-3-scanner.md` | `LibraryScanPort` | `scanner/*` (except `MediaProbeData.js`), `utils/parsers/*`, `utils/scandir.js`, `utils/fileUtils.js` (as used), `managers/CoverManager.js` (`saveEmbeddedCoverArt`, `saveEbookCoverArt`) | 2: SC1 file level (scan data, audio file scanner, metadata file parsers, book and podcast scanners), then SC2 library level (`LibraryScanner`, `LibraryItemScanner`, `Scanner` quick match, `matchLibraryItems` entry) | SH; SC2 on SC1 |
| WC Watcher + cron | `2026-12-16-plan-3-watcher-cron.md` | `WatcherPort`, `CronPort` | `Watcher.js`, `managers/CronManager.js`, `libs/watcher`, `libs/nodeCron` | 1 | SH; calls `ports.scan` (SC2), `ports.podcastDownloads.runEpisodeCheck` (PD), `ports.backups.updateCronSchedule` (BN) through ports |
| PD Podcasts | `2026-12-16-plan-3-podcasts.md` | `PodcastDownloadPort` | `managers/PodcastManager.js`, `objects/PodcastEpisodeDownload.js`, `utils/podcastUtils.js` (parts Plan 2 did not port), `utils/ffmpegHelpers.js` (`downloadPodcastEpisode`, episode tagging) | 1 | SH; SC1 (`AudioFileScanner` episode metadata, `scanLibraryItem` via `ports.scan`) |
| MT Media tools | `2026-12-16-plan-3-media-tools.md` | `TranscodePort`, `MediaToolsPort` | `objects/Stream.js`, `managers/AbMergeManager.js`, `managers/AudioMetadataManager.js`, `utils/ffmpegHelpers.js` (the rest), `PlaybackSessionManager.removeOrphanStreams` | 1 | SH |
| BN Backups + notifications | `2026-12-16-plan-3-backups-notify.md` | `BackupPort`, `NotificationPort`, `EmailPort` | `managers/BackupManager.js`, `objects/Backup.js`, `managers/NotificationManager.js`, `managers/EmailManager.js` | 1 | SH; WC's cron library (WC task 1) for the backup schedule |

What each area must also carry (from the roadmap and the rulings; every bullet lands in exactly one task of the named file):

- **SC:** scanned podcast and book descriptions are HTML-cleaned as legacy does (Carried from Plan 4; `lib/sanitize.ts` exists); `matchLibraryItems` is A7's (`deps.areas.metadata`), the scanner's library-level task wires `Scanner.matchLibraryItems` callers to it; pending cases `libraries: scan as admin`, `libraries: scan as root, force`, `items: scan Book Solo as admin`, `items: batch scan as admin`; A7.3 (5) port members `addScanning` / `isScanCanceled` / `removeScanning` implemented.
- **WC:** the two stale-session sweeps on legacy's `30 0 * * *` cron (`PlaybackSessionService.closeStaleOpenSessions` via `deps.areas.playback.playbackSessions`, `ShareRegistry.closeStaleOpenShareSessions` via `deps.shares`); the podcast cron (`CronManager.js:121-240`) calls `ports.podcastDownloads.runEpisodeCheck`; `removeCronForLibrary` stays uncalled on library delete (legacy bug kept, row already in `server/porting/libraries.md`); `scannerDisableWatcher` honoured at start.
- **PD:** `runEpisodeCheck` (P3-R1) calls `deps.areas.podcasts.checkNew.checkPodcastForNewEpisodes(item, dateToCheckForEpisodesAfter, maxNewEpisodes = 3)`, keeping legacy's date argument (A6.3 ruling (a)), and emits the RSS feed failure notifications through `ports.notifications`; P2-R40 (episode download fetch passes `stopOnProtocolChange`, no http→https retry); `clearDownloadQueue` keeps legacy's queue-wide empty check and emits `episode_download_queue_cleared` with the item id itself (A6.3 ruling (b)); pending cases `podcasts: opml create as admin`, `podcasts: download episodes as admin`.
- **MT:** security task: every `encodeM4b` option that reaches ffmpeg arguments (`bitrate`, `codec`, `channels`, …) is validated (`CARRY Plan 3` comment in `server/src/routes/api/admin.ts`); pending cases in `pending/plan3/playback.ts`, the two `items: ffprobe …` / `items: metadata object …` cases, and the four `tools: …` cases.
- **BN:** security task: the uploaded backup file name is cleaned as `BackupManager.js:110` does (`CARRY Plan 3` comment in `routes/api/admin.ts`), and zip entries never extract outside the target; backups stay restorable on legacy 2.38 and the reverse (spec §8.8); `apply` emits `backup_applied`; email and notifications are proven with a local fake SMTP server and a local HTTP sink (no real mail or network); the Apprise URL stays unguarded by SSRF (Plan 2 owner decision 1, reference comment at the call site); pending cases `notifications: …`, `emails: …`, `backups: …` in `pending/plan3/admin.ts`, whose `<id from setup>` paths become the harness's `{{setup.<n>.<key>}}` placeholder (P2-R43, A8.4 carry).

### How parity is proven (each area puts the matching one in its test steps)

- **Sockets:** the SH5 socket contract harness (scripted `socket.io-client` runs the same steps against legacy and new; events and payloads compared). Every area that emits an event adds at least one socket case for it in `contract/sockets/<area>.ts`.
- **Scanner:** both servers scan the same fixture media folder; resulting DB rows (`dbTables`) and emitted events (socket case with an HTTP step) compared.
- **ffmpeg:** generated argument lists compared with legacy's for the same input (unit test: the legacy helper builds its fluent-ffmpeg command with a stub that records `_getArguments()`; the new code's list must equal it), plus one real run on a tiny audio fixture in CI.
- **Backups:** cross-restore between new and legacy (a test that starts legacy through `contract/src/servers.ts`).
- **Email, notifications:** a local fake SMTP server and a local HTTP sink (stub server keys under `/backups-notify/`); no real mail or network.

## Branches, merges and shared files

- **Wave 0:** SH on `modernize/p3-shared`, one worker, tasks SH1–SH5 in order. Merged into `feat/modernize-stack` before any area starts.
- **Wave 1, in parallel:** SC1 (`modernize/p3-scan-files`), WC (`modernize/p3-watcher-cron`), MT (`modernize/p3-media-tools`), BN (`modernize/p3-backups-notify`), PD (`modernize/p3-podcasts`), each branched from the head after SH, each in its own Herdr worktree (`scripts/worktree-setup.sh` provisions it; run `bun install` at the root after pulling, SH adds dependencies). SC2 (`modernize/p3-scan-library`) branches after SC1 merges. PD codes against SC1's Interfaces block with fakes until SC1 merges, then `git merge feat/modernize-stack` (never rebase). BN's backup schedule waits for WC task 1 (cron library) the same way.
- **Merge order when several are ready:** SC1, WC, MT, BN, PD, SC2. Merging is `git merge --no-ff` by the coordinator after the area's task reviews pass and its CI is green, then `cd server && bun test` and `bun contract/src/run.ts` on the merge, then push.
- **What an area touches:** its own `server/src/<area>/**` service files, `server/test/<area>/**`, `server/porting/<area>.md` (created by the area if missing), `contract/sockets/<area>.ts`, `contract/cases/p3-<area>-*.ts`, `contract/stubs/<area>.ts`, and the shared files below, only at the lines named.
- **Shared files, their lines, and who resolves conflicts (always the coordinator, at merge):**
  - `server/src/ports/real.ts` (created by SH4): one line per port in `createPorts`; an area replaces only its ports' lines (`// <port>: <area> replaces`). Keep the separating comment lines so edits never touch adjacent lines.
  - `server/src/background.ts` (created by SH4): `startBackground` / `stopBackground`; an area adds its service's `start()` / `stop()` call at its numbered slot (the slots follow legacy `Server.init` order, SH4). Areas add no other line.
  - `server/src/ports/noop.ts` and `server/test/helpers/recording-ports.ts`: only SH1 edits them in Plan 3 (areas never do; the real ports no longer use the no-op entries, tests keep the recording ones). Task C decides what stays.
  - `server/src/composition.ts`, `server/src/index.ts`, `server/src/serve.ts`, `server/src/app.ts`: SH only. Areas never edit them.
  - `server/package.json`, root `bun.lock`: the task that pins a dependency (SH2, SH5, WC, BN, …) commits the lockfile in a standalone commit whose subject starts `shared: deps`; the coordinator cherry-picks it onto `feat/modernize-stack` at once and tells the other workers to `git merge feat/modernize-stack`. Two areas never pin the same package (zip: BN; watcher, cron: WC; mail: BN).
  - `contract/cases/pending/plan3/*.ts`: an area task removes the entries it moved live; the coordinator resolves line conflicts. `contract/cases/index.ts` and `contract/src/**`: SH5 only.
  - `server/PORTING.md`: Plan 3 adds one Conventions bullet per shared helper (SH) and nothing else; area deviations go in `server/porting/<area>.md`.
- **Shared code found wrong or missing during an area:** a separate commit whose subject starts `shared:`, touching only shared files, named in the area report; the coordinator cherry-picks it onto `feat/modernize-stack` and tells the other workers to merge.
- **Cross-area calls:** only through `deps.ports.<port>` or `deps.areas.<area>` read at call time. A consumer whose producer has not merged writes its tests against the recording port and keeps the contract cases that need the producer in `contract/cases/pending/plan3/<consumer>-needs-<producer>.ts`; task C registers them.

### Pending contract files and their owning task

| File | Cases | Owner |
|---|---|---|
| `contract/cases/pending/plan3/libraries.ts` | `libraries: scan as admin`, `libraries: scan as root, force` | SC2 |
| `contract/cases/pending/plan3/items.ts` | `items: scan Book Solo as admin`, `items: batch scan as admin` | SC2 |
| `contract/cases/pending/plan3/items.ts` | `items: ffprobe the Book Solo m4b as admin`, `items: metadata object of Book Solo as admin` | MT |
| `contract/cases/pending/plan3/playback.ts` | all (transcode, public track redirect, five `hls: live stream …`) | MT |
| `contract/cases/pending/plan3/admin.ts` | `tools: …` (4) | MT |
| `contract/cases/pending/plan3/admin.ts` | `notifications: …` (3), `emails: …` (2), `backups: …` (8, including `upload with a traversal name`) | BN |
| `contract/cases/pending/plan3/podcasts.ts` | `podcasts: opml create as admin`, `podcasts: download episodes as admin` | PD |

The owning task moves its cases into `contract/cases/p3-<area>-<topic>.ts` (auto-discovered), makes them match, and deletes them from the pending file in the same commit. Socket cases have no pending file: SH5 creates `contract/sockets/` with the shared cases; each area adds its own file.

---

### Task C: Close Plan 3

**Files:**
- Modify: `server/src/background.ts` (start order), `server/src/ports/noop.ts`, `server/test/helpers/recording-ports.ts`, `contract/cases/pending/plan3/` (removed when empty), `server/PORTING.md`, `server/porting/*.md`, `docs/superpowers/plans/2026-12-07-modernization-roadmap.md`, `.github/workflows/modernize-ci.yml` (shard count, if needed)

- [ ] **Step 1: Pending sweep.** Every case in the table above is live and matches: `bun contract/src/run.ts --case <name>` for each → no diffs. Any `pending/plan3/<consumer>-needs-<producer>.ts` left by an area is moved live now. `git rm` the empty `contract/cases/pending/plan3/` files. `ls contract/cases/pending/plan3` → no such directory.
- [ ] **Step 2: Port check.** `grep -n "noopPorts" server/src` → only `ports/noop.ts` itself (or nothing, if no test needs it: then `git rm` it and its test). `createPorts` has no no-op entry left: `grep -n "noop" server/src/ports/real.ts` → nothing.
- [ ] **Step 3: Start-up order.** `startBackground` matches legacy `Server.init` + `start()` order (SH4 slots): orphan streams cleanup, binaries, (DB, tokens, logs, cache paths, shares: already in `buildDeps`), backups `init`, cron `init(libraries)`, watcher (skipped with `[Server] Watcher is disabled` when `scannerDisableWatcher`), then listen, then sockets. `stopBackground` reverses legacy `Server.stop`: watcher close, sockets close, then the rest. The SH4 order test still passes with every real service: `cd server && bun test test/background.test.ts` → PASS.
- [ ] **Step 4: Full gates.** `cd server && bun test` → pass; `bunx tsc --noEmit -p server` and `-p contract` → clean; `bun contract/src/run.ts` → all HTTP and socket cases match; `scripts/check-no-macos.sh` → clean.
- [ ] **Step 5: CI time.** Read the last `contract` matrix run's slowest shard (2.2 min of 4 at Plan 2 close). Over 10 minutes → raise the shard count until the slowest is under 8. Push; CI green.
- [ ] **Step 6: Docs.** `server/PORTING.md`: Plan 3 rows closed; each `server/porting/<area>.md` lists its deviations. Roadmap: row 3 → done (date, head); "Carried from Plan 3" lists what Plan 5 picks up (Docker ffmpeg version check, the rollback check's backup half now has a test to reuse, anything the areas carried).
- [ ] **Step 7: Final whole-branch review** (one reviewer on the most capable model, diff `6bb17a81..HEAD`, Plan 3 index and area files as the brief). Every finding fixed (Minors and Nits included), gates re-run, pushed.
- [ ] **Step 8: Commit** `docs(roadmap): close plan 3`
