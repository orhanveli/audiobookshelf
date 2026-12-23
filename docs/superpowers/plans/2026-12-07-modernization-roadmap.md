# Stack Modernization — Plan Roadmap

**Spec:** `docs/superpowers/specs/2026-12-07-stack-modernization-design.md`

The spec spans several subsystems, so it is delivered as a sequence of plans. Each plan produces working, tested software on its own. Later plans are written when their predecessor lands, because they build on its interfaces (they are not pre-written so they don't drift).

| # | Plan | Branch | Depends on | Parallel workers | Status |
|---|---|---|---|---|---|
| 0 | GHCR publishing + legacy `2.38.0` rollback image | `chore/ghcr-publish` → `master` | — | 1 | written |
| 1 | Backend foundation: layout move, Bun workspace, config, SQLite/Drizzle, contract harness + fixtures, HTTP skeleton, auth, first endpoints, porting guide, CI | `feat/modernize-stack` | — | 1 (sequential) | done (2026-12-08, head 08e0e4ce) |
| 2 | Backend API areas: every remaining `/api`, `/hls`, `/public`, `/feed`, OIDC route ported to contract parity; shared SSRF-safe `fetch` wrapper and the static/media Range helper come first | sub-branches of `feat/modernize-stack` | 1 | one worker per area (≈6–8) | done (2026-12-15, head b0bb375d) |
| 3 | Realtime + background: Socket.IO service, scanner, watcher, cron, tasks, podcasts, backups, ffmpeg, email/notifications | sub-branches | 1 (parts of 2) | 3–4 | after 1 |
| 4 | Frontend: React rewrite of `legacy/client` (Vite SPA, shadcn/ui, TanStack Query/Router, Zustand; same look) | sub-branches | 1 (runs against legacy server; API unchanged) | 3–5 | done (2026-12-15, head 989de143) |
| 5 | Docker image, full parity sweep, rollback check, cutover | `feat/modernize-stack` → `master` | 2, 3, 4 | 1 | last. At cutover re-check `.github/workflows/ghcr-publish.yml`: its `paths` filter and build context still use the pre-move layout (`client/**`, `server/**`, `index.js`, `tsconfig.server.json`, `Dockerfile`) |

**Gates between plans:** contract suite green for everything ported so far; `bun test` green; no macOS-specific code (`grep` gate from Plan 1 Task 10).

**Owner-only steps** (never done by agents without asking): pushing tags, publishing releases, changing GHCR package visibility, merging to `master`, the mobile-app test pass before cutover.

## Carried from Plan 1

Most carries are rows in `server/PORTING.md` (pending contract cases, OIDC, logging sinks, path case). These are not:

- **Plan 2 planning:** contract CI time grows with mutating cases (two server starts each). Before the case count doubles, group cases that can share a fresh server pair, or split areas into a job matrix (20-minute job timeout).
- **Plan 2 settings/auth area:** the "local auth disabled" login behaviour is unit-tested only; per-case `env`/`setup` (contract README) now lets it become a contract case.
- **Plan 5 or a separate fix:** the Cypress "Component Tests" job fails with `* is not a valid URL` on `master` too (run 47887273166 on b7fc1d60); expect a red check on branch PRs until fixed.

## Carried from Plan 2

Every route of `ApiRouter`, `HlsRouter`, `PublicRouter`, `/feed`, `/auth/openid*` and the `Server.js` routes is ported (inventory in the Task F report). Most carries are rows in `server/porting/*.md`. These are not:

- **Plan 3, ports to implement** (`server/src/ports.ts`, `Plan3Ports`; `ports/noop.ts` answers the 500 page / does nothing until then): `RealtimePort`, `TaskPort`, `LibraryScanPort`, `WatcherPort`, `CronPort`, `PodcastDownloadPort`, `TranscodePort`, `MediaToolsPort`, `BackupPort`, `NotificationPort`, `EmailPort`. `PodcastDownloadPort` keeps legacy's queue-wide check in `clearDownloadQueue` (progress ledger, A6.3 correction).
- **Done in Plan 3 (BN2, contract case live), `BackupPort.upload` (security):** the route passes the client's backup file name as sent (`server/src/routes/api/admin.ts`, `CARRY Plan 3` comment); the port must sanitise it as legacy does (`BackupManager.js:110`, path traversal guard). The pending case `backups: upload with a traversal name` in `contract/cases/pending/plan3/admin.ts` needs a real backup zip to go live.
- **Done in Plan 3 (MT2), `MediaToolsPort.encodeM4b` (security):** the route passes the `qs`-parsed query as legacy passes it (`routes/api/admin.ts`, `CARRY Plan 3` comment); the port must validate every value that reaches the ffmpeg arguments.
- **Plan 3, episode downloads (P2-R40):** the guarded download fetch passes `stopOnProtocolChange` (`lib/safe-fetch.ts`), so a cross-protocol redirect fails as in legacy (ssrf-req-filter's single agent), with no http→https retry (that retry is feed-only). A2's cover and author image downloads already do this. **Reversed 2026-12-23 (upstream #5230):** episode, cover and author image downloads follow such redirects, every hop's address checked; only feed requests keep the rule.
- **Plan 3, `clearDownloadQueue`:** it emits `episode_download_queue_cleared` with the item id itself (only the queue knows what it removed; A6.3 ruling (b)), after legacy's queue-wide empty check (above).
- **Plan 3, entry points the cron and scanner must call:** `PlaybackSessionService.closeStaleOpenSessions` (`deps.areas.playback.playbackSessions`), `ShareRegistry.closeStaleOpenShareSessions` (`deps.shares`), `PodcastCheckNewService.checkPodcastForNewEpisodes` (`deps.areas.podcasts.checkNew`; keep legacy's `dateToCheckForEpisodesAfter` argument, A6.3 ruling (a)) and `matchLibraryItems` (`deps.areas.metadata`, legacy `Scanner.matchLibraryItems`). Until Plan 3 runs the two stale-session sweeps, open playback and share sessions only pile up in memory (each `GET /public/share/:slug` without a cookie opens a new one).
- **Plan 3, pending cases:** `contract/cases/pending/plan3/{admin,items,libraries,playback,podcasts}.ts` move into `contract/cases/` once their port exists (header of each file names the port).
- **Plan 3, cron hooks:** the routes already call `ports.cron.updateLibraryScanCron`, `checkUpdatePodcastCron` and `updateBackupCronSchedule`; `removeCronForLibrary` is deliberately not called on library delete (legacy bug kept, row in `server/porting/libraries.md`). Plan 3 owns the cron schedules themselves.
- **Plan 3, log listener socket events:** `set_log_listener` and `remove_log_listener` (admin sockets) and the `log` event must call the listener registry in `server/src/lib/log-sinks.ts` (`addListener`, via `deps.areas.admin`).
- **Plan 5:** `contract/cases/pending/` keeps only recorded deviations (never registered, they differ from legacy on purpose): the cases for fixes over legacy, which the owner should know about before cutover, are listed in `server/porting/*.md` (security fixes such as P2-R21's per-request lists and P2-R50's OIDC ID-token algorithms, P2-R20 progress allow-list, P2-R23 Bun `Content-Disposition`, P2-R30, P2-R33, P2-R44; path case R22 in `porting/libraries.md`). Plan 5's parity sweep expects these diffs and nothing else. The CI contract shard count was re-checked at the close of Plan 3: 4 shards, slowest 2.5 min.

## Carried from Plan 4

The React client (`client/`) is done and checked against the legacy server; these are for Plan 5 and cutover:

- **Bun server serves `client/dist`** (Plan 5): what it must do is in the Plan 4 index, section "Serving `client/dist`" (`2026-12-08-plan-4-react-frontend.md`): static files under `${ROUTER_BASE_PATH}/` after the API and server routes, then `index.html` for every other `GET`/`HEAD` that accepts HTML, with the SPA fallback recorded as a deviation in `server/PORTING.md`. `sw.js` (service worker, scope `${ROUTER_BASE_PATH}/`) and `manifest.webmanifest` are plain files at the dist root; `.js`/`.mjs` must be served as `text/javascript` (a worker or module with another type is refused).
- **Docker client stage** (Plan 5): `bun install --frozen-lockfile`, then `ROUTER_BASE_PATH=$ROUTER_BASE_PATH bun --bun run --cwd client build` (no Node in the Bun image).
- **Workflows still on `legacy/client`** (cutover): `.github/workflows/component-tests.yml` (Cypress) and `i18n-integration.yml` must move to `client/src/strings` and Vitest, or go. The Cypress assertions are already carried by Vitest (`client/PORTING.md`, "Coverage audits"). `modernize-ci.yml` `client-e2e` builds `legacy/client`: the smoke flows run against the legacy server and `e2e/sw-replace.spec.ts` replays the legacy service worker, so once `legacy/` is deleted point the smoke flows at the Bun server and keep or retire the swap check.
- **Owner checks at cutover:** `client/PORTING.md`, "Plan 5 hand-off: cutover checks": the 15-screen spot-check list, the known data differences and the large-library result, with the commands that regenerate the captures. The Chromecast real-device check was dropped by the owner (2026-12-09); Cast is tested with fakes only.
- **Server-side HTML sanitizing:** the client renders descriptions and show notes as legacy did, relying on the server. The Bun server already sanitizes episode `PATCH` bodies and feed descriptions as legacy does (Plan 2); scanned podcast and book descriptions must be sanitized by the Plan 3 scanner port (legacy `PodcastScanner`, `BookScanner`).
- **Open owner questions:** none. The three from 2026-12-08 (update URL, oldest browser, trix 2) were answered.

## Carried from Plan 3

All ports are real services. Differences from legacy are rows in `server/porting/*.md`, rulings in `2026-12-16-plan-3-rulings.md`, and what users notice in `2026-12-16-plan-3-release-notes.md`. For Plan 5 and cutover:

- **Docker image, ffmpeg:** the server no longer checks the version of ffmpeg and ffprobe and downloads nothing (`server/porting/media.md`), so the image must ship a version the tests ran with. Set `FFMPEG_PATH`, `FFPROBE_PATH` and `NUSQLITE3_PATH`. Check with the shipped build: the `rtng` and series atoms of m4b files (#5670), and the full-disk lines of ffmpeg 5 and 6.0 (`server/porting/media-tools.md`).
- **Docker image, stop:** `docker stop` waits 10 s by default and the server's own limit is 10 s too (`SHUTDOWN_TIMEOUT_MS`); the background services take at most about 5 s of it. Check the exit code with a scan, a download and an encode running.
- **Rollback check, backup half:** `contract/test/p3-backups-cross-restore.test.ts` restores backups between legacy and this server in both directions and compares full table dumps. Reuse it with the final image.
- **Dependencies:** `bun audit` reported 27 advisories (16 high) on 2026-12-23, among them `ws` through socket.io and `minimatch` through vite-plugin-pwa and archiver. Go through them before the release.
- **CodeQL:** alerts 67 and 68 (`PreviewCover.tsx`) are false positives for the owner to dismiss. Look at the alert list again before the merge to `master`; `legacy/` has its own until it is deleted.
- **Mobile apps (owner test pass):** what the apps send when an item is marked as unfinished (#5844) could not be checked, their source is not here. Also try offline sync, casting a transcoded stream and the download queue.
- **Large databases:** a restore blocks the server while the rows are copied: 2.4 s for 200,000 progress rows and 20,000 items (181 MB).
- **File moved between items:** the watcher queues only the new path (`WatcherService.onFileRename`), as legacy, so the old book keeps a stale track until the next library scan (`server/porting/watcher-cron.md`). A fix would queue the old path too.

For the owner to know or decide:

- **Apprise URL:** still without a private-address guard, as in legacy.
- **The live legacy server** has the faults fixed here: by reading and parser tests, one crafted upload (audio tags, epub, zip, a folder name) or feed can stop it; an m4b encode can lose an original; a bad library schedule keeps it from starting. This also holds for the `2.38.0` rollback image.
- **Kept as in legacy:** `/hls` needs only the session id; task titles (podcast and episode names) go to every user; a file move is cut 4 s after a shutdown begins, with the original in the item cache.
- **A damaged live database** is not replaced by a restore; the message gives the steps. Swapping the file would be a decision of its own.

Upstream issues judged good but not done (design, schema or size; triaged 2026-12-23):

- Scanner and metadata: #5213, #3649, #5839, #4120, #2163, #4963, #5117, #4655, #5538, #3829, #5670, #5265, #5273, #5103, #4781, #5367, and the check whether the reports on mixed-up items are solved by the new matching: #5010, #1447, #4943, #4981, #5332, #1525.
- Playback and progress: #5627 and the third point of #5844 (an old session overwrites newer progress), #5165, #4087.
- Podcasts and feeds: #836, #2494, #5272, #3853, #5072, #5152, #3976, #4305, #2196.
- Library, search and lists: #5667, #5820, #4205, #2833, #3432, #599, #2653, #4484, #5170, #5713, #3569, #4033, #4255, #5278, #4934.
- Login and administration: #5287, #3006, #2878, #4832, #5884, #4675, #4704, #4744, #3562.
- Tools and providers: #1936, #2971, #5470, #5849, #5529. Image hardening: #5653 (Plan 5).
