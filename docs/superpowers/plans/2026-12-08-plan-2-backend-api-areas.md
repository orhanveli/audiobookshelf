# Plan 2: Backend API Areas Implementation Plan (index)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every remaining legacy route under `/api`, `/hls`, `/public`, `/feed` and `/auth/openid*` exists on the new server and matches legacy in the contract suite, except the routes listed in "Blocked on Plan 3", which are registered, permission-checked and wired to a Plan 3 port.

**Architecture:** Seven shared tasks run first on `feat/modernize-stack`: contract harness scaling and stubs (S1), fixture extension (S2), file/Range, upload, zip and SSRF-safe fetch helpers plus every Plan 2 dependency (S3), the Plan 3 ports plus a per-area scaffold so area workers never edit the same file (S4), the library item model and serializers (S5), item access rules, the item middleware, the series/author item query and the progress/session serializers (S6), and the feed, share, playlist-removal cores and the playlist serializer several areas use (S7). Then eight area workers (A1–A8) port one area each in parallel on sub-branches, following `server/PORTING.md`. A final task (F) closes pending cases, CI time and the roadmap.

**Tech Stack:** Bun 1.4.5, TypeScript (strict), Hono 4 (`^4.13.23`; do not move to Hono 5 in this plan), Drizzle on `bun:sqlite`, `jose`, `bun test`, the `contract/` parity harness. New runtime dependencies, exact pins (checked with `npm view` on 2026-12-08), all installed by S3 (areas never edit `server/package.json` or `bun.lock`): `busboy@1.6.0`, `qs@6.17.1` (one pinned deviation from legacy's 6.11.0, see S3), `openid-client@6.9.1` (A3), `xml2js@0.5.0` and `htmlparser2@8.0.1` (A6), `p-throttle@4.1.1` (A7); the last three are the versions `legacy/package-lock.json` resolves. Byte-producing libraries follow the rule in Global Constraints.

**Spec:** `docs/superpowers/specs/2026-12-07-stack-modernization-design.md` (§2, §3, §5.2 HTTP/static/auth/outbound, §5.6). Roadmap row 2: `docs/superpowers/plans/2026-12-07-modernization-roadmap.md`. House rules: `server/PORTING.md` (Conventions + Recipe), `contract/README.md`.

**Files of this plan:**
- This index: Global Constraints, Review Focus, owner decisions, spec notes, the Plan 3 seam, branch and merge flow, task F.
- Shared tasks S1–S7: `2026-12-08-plan-2-shared.md`.
- One file per area, each with its route inventory (route, legacy handler, task) and its tasks:
  - A1 `2026-12-08-plan-2-libraries.md`
  - A2 `2026-12-08-plan-2-items.md` (items, files, covers, authors, series, cache, upload)
  - A3 `2026-12-08-plan-2-users-auth.md` (me, users, API keys, OIDC, auth settings)
  - A4 `2026-12-08-plan-2-playback.md` (sessions, play, `/hls`, `/public`, shares)
  - A5 `2026-12-08-plan-2-collections-feeds.md` (collections, playlists, RSS feeds, `/feed`)
  - A6 `2026-12-08-plan-2-podcasts.md`
  - A7 `2026-12-08-plan-2-metadata.md` (search, providers, custom providers, match)
  - A8 `2026-12-08-plan-2-admin.md` (settings, tags/genres, logger + sinks, backups, filesystem, notifications, emails, stats, tools, tasks)

Every legacy route is in exactly one area file. Routes in no area: the `client/dist` static files and SPA fallback routes (`Server.js:396-426`) belong to Plan 4/5; `express.static(appRoot/static)` (`Server.js:348`) serves a directory that does not exist in legacy, so it is not ported (A8 notes it in its deviations file); `/internal-api` is dropped (spec §2); `/socket.io` is Plan 3.

## Global Constraints

- Everything in Plan 1's Global Constraints still holds: version `2.39.0`; env names unchanged; DB at `${CONFIG_PATH}/absdatabase.sqlite`, **no schema changes**; Sequelize date strings, `0/1` booleans, JSON as TEXT; header parity; `bun install --production --omit=peer --frozen-lockfile`; legacy wins over this plan when they disagree (and the plan gets a note).
- Linux Docker is the only deploy target: no macOS-specific code; paths come from env/config. `scripts/check-no-macos.sh` stays green.
- Never put credentials in URLs. The documented legacy exceptions stay as they are: `?token=` on `/api` (Plan 1), and the OIDC callback's `?setToken=&accessToken=` redirect to the web client (A3 records it in its deviations file as a forced exception).
- HTTP API and socket protocol stay compatible with the current mobile apps and the legacy client. Socket events are emitted through `RealtimePort` with legacy's event names and payloads.
- Every review finding gets fixed, Minors and Nits included.
- Owner-only: merging to `master`, force-push, tags, releases, GHCR visibility. Workers push their sub-branch with a plain `git push`; the coordinator merges sub-branches into `feat/modernize-stack`.
- Workers avoid `rm` (each one waits for owner approval): use `git mv`, scratch dirs, or `fs.rm` inside test code.
- New env names this plan reads, all from legacy: `USE_X_ACCEL` (S3), `DISABLE_SSRF_REQUEST_FILTER`, `SSRF_REQUEST_FILTER_WHITELIST`, `EXP_PROXY_SUPPORT` (S3), `PODCAST_DOWNLOAD_TIMEOUT` (S3). Added to `AppConfig` in S3; nothing else may read `process.env`.
- Libraries whose output bytes reach a client (XML, RSS, zip, HTML scraping) use the version `legacy/package-lock.json` resolves, or a TypeScript port of the copy vendored in `legacy/server/libs/<name>` (`rss`, `archiver`, `xml`, `nodeCron`). A different version is allowed only with a contract case that proves byte parity.
- Logging only through `lib/logger.ts`; no `console.*` in `server/src`.
- One transaction idiom: `db.transaction(fn, { behavior: 'immediate' })` (PORTING R10/R27).
- No handler throws on purpose; legacy's status and body for every error path.
- No new behaviour: no extra validation, fields, status codes or log lines. A legacy bug is ported as is and gets a row in the area's deviations file, unless it is a security bug: then it is fixed, gets a row, and a contract case pins the fixed behaviour.

## Review Focus

- **Seeking in a large audio file** (a 1–2 GB `.m4b`): `Range: bytes=<mid>-`, `If-Range`, `HEAD`, and a range past the end must answer like Express `send` (206 + `Content-Range`, 200 when `If-Range` fails, 416 + `bytes */<size>`), streamed without reading the file into memory. Pinned in S3 (unit test on a generated sparse 2 GB file, asserting the response body is a stream and RSS stays flat) and A2 (contract cases on the fixture `.m4b`).
- **Multi-GB uploads** (`POST /api/upload`, `POST /api/items/:id/cover`, `POST /api/backups/upload`): legacy has no size limit and writes to `${METADATA_PATH}/tmp`. The new server must stream to a temp file, not buffer, and Bun's request body size limit must not cut it off. Pinned in S3 (a 300 MB streamed multipart upload in a unit test) and A2 (`/upload` contract case).
- **User with tag restrictions or `canAccessExplicitContent: false`**: the item must disappear everywhere it can be reached (item, cover is public by design, search, series, authors, personalized shelves, collections, playlists, feeds, sessions, downloads). Pinned in S6 (`checkCanAccessLibraryItem` and the permission where-clauses) and by the new actor `tagged` in every area's cases.
- **Mobile OIDC login** (`audiobookshelf://oauth` redirect, client-supplied `state`, PKCE `S256`) and the web callback's open-redirect checks (`//evil`, `/\evil`, other origin, path outside the base path). Pinned in A3 unit tests against a stub identity provider and in contract cases for every 400/302.
- **Outbound URL that resolves to a private, loopback or link-local address**, including one reached through a redirect or a DNS name that resolves to several addresses: refused exactly where legacy refuses it (cover/author image downloads, podcast feeds, episode URLs), honouring the three SSRF env vars. Pinned in S3 (unit tests with a stub resolver) and A6/A2 (contract cases using `SSRF_REQUEST_FILTER_WHITELIST` for the stub server).

## Owner decisions (were open questions)

Answered by the owner on 2026-12-08: both take the default in brackets.

1. **SSRF guard on admin-set URLs.** Legacy guards cover/author image downloads, podcast feeds and episode downloads, but not the custom metadata provider URL (`providers/CustomProviderAdapter.js:57`), the Apprise URL (`managers/NotificationManager.js:224`, Plan 3) or OIDC discovery (`auth/OidcAuthStrategy.js:467`). All three are set by an admin. [Keep legacy: unguarded, with a reference comment at each call site.] **Owner: keep legacy.** Guarding them would refuse self-hosted providers and Apprise on the LAN unless listed in `SSRF_REQUEST_FILTER_WHITELIST`. Affects A3.5, A7.1, Plan 3.
2. **Security bugs found in legacy during the port.** [Fix, record a deviation row, pin the fixed behaviour with a contract case, and list it in the area report so the owner sees each one.] **Owner: fix them.** The alternative is to port them as is and fix after cutover.

### Spec notes

Where this plan deliberately differs from the spec's wording (the spec is not edited; "legacy wins" applies):
- **API cache (spec §5.2 "Structure" lists it among the shared middleware).** Legacy's `ApiCacheManager` (`router.get(/^\/libraries/, …)`) is not ported: a cache is invisible to clients except for staleness. Only its routing side effect is ported (the `GET,HEAD` passthrough that makes `OPTIONS /api/libraries/<x>` answer 200, A1.4). The deviation row "Response cache" stays in `server/porting/libraries.md`.
- **SSRF guard scope (spec §5.2 "Outbound HTTP" lists "metadata providers, custom providers").** The same sentence says "applied everywhere legacy applies it", and legacy guards only cover and author-image downloads, podcast feeds and episode downloads. So built-in metadata providers call their fixed public hosts with plain `fetch`, and the admin-set URLs (custom metadata provider, Apprise, OIDC discovery) stay unguarded per owner decision 1. Each unguarded call site carries a one-line legacy reference comment.

---

## The Plan 3 seam

Plan 3 owns Socket.IO, scanner, watcher, cron, the task manager, podcast downloads, backups, ffmpeg transcoding and encoding, and email/notification sending. Plan 2 handlers reach that work only through the ports below, defined in S4 (`server/src/ports.ts`), passed as `deps.ports`, with a no-op implementation in production until Plan 3 replaces each one. Plan 2 code never imports a Plan 3 module.

Behaviour of the no-op ports (`server/src/ports/noop.ts`):
- Fire-and-forget methods (emits, enqueue, cron/watcher updates) do nothing and return `void`.
- Read methods return what legacy returns at idle: empty arrays, `null` stream, `false` for "is scanning/encoding".
- Methods whose result legacy awaits before answering (backup create/apply/upload, email send, notification test send, ffprobe, item scan) reject with `PortNotReadyError`; `app.onError` turns that into the 500 page. Their success cases live in `contract/cases/pending/plan3/<area>.ts`.
- `scan.scan(library, force)` resolves at once (nothing runs). Plan 3's resolves when the scan has finished: legacy answers 200 first, then awaits the scan, recounts the library's issues (`FilterDataCache.resetLibraryIssuesFilterData`) and logs `[LibraryController] Scan complete` (`LibraryController.js:1273-1279`), so A1 does the same with the port.

Where a legacy manager writes the response itself (`EmailManager.sendTest` / `sendEBookToDevice`, `BackupManager.requestCreateBackup` / `requestApplyBackup` / `uploadBackup`), the port answers `PortResult<T> = { ok: true; value: T } | { ok: false; status: number; message?: string }` (P2-R8). The handler sends `value` as legacy does on success; on `ok: false` it answers `res.status(status).send(message)` (`text/html`), or `sendStatus(status)` when there is no `message`. `NotificationPort.fireTestEvent(fail)` takes legacy's `req.query.fail === '1'`.

`server/test/helpers/recording-ports.ts` gives every port a recording implementation (`{ ports, calls }`); unit tests assert legacy's event names, recipients and payloads through it, in a whole app via `makeApp({ ports })` (`buildDeps(config, { ports })`).

### Blocked on Plan 3

Registered in Plan 2 with legacy's permission checks and validation (their 4xx cases are live contract cases); their success path needs the Plan 3 service:

| Route | Port | Area |
|---|---|---|
| `POST /api/libraries/:id/scan`, `POST /api/items/:id/scan`, `POST /api/items/batch/scan` | `LibraryScanPort` | A1, A2 |
| `GET /api/items/:id/ffprobe/:fileid`, `GET /api/items/:id/metadata-object` | `MediaToolsPort` | A2 |
| `POST/DELETE /api/tools/item/:id/encode-m4b`, `POST /api/tools/item/:id/embed-metadata`, `POST /api/tools/batch/embed-metadata` | `MediaToolsPort` | A8 |
| `POST /api/backups`, `DELETE /api/backups/:id`, `GET /api/backups/:id/download`, `GET /api/backups/:id/apply`, `POST /api/backups/upload`, `PATCH /api/backups/path` | `BackupPort` | A8 |
| `GET /api/notifications/test`, `GET /api/notifications/:id/test` | `NotificationPort` | A8 |
| `POST /api/emails/test`, `POST /api/emails/send-ebook-to-device` | `EmailPort` | A8 |
| `POST /api/podcasts/:id/download-episodes`, `POST /api/podcasts/opml/create`, the download half of `GET /api/podcasts/:id/checknew` | `PodcastDownloadPort` | A6 |
| `GET /hls/:stream/:file`, the transcode branch of `POST /api/items/:id/play[/:episodeId]` and of `GET /public/session/:id/track/:index` | `TranscodePort` | A4 |

Routes whose legacy response does not wait for the background work (`GET /api/tasks`, `GET /api/backups`, `POST /api/watcher/update`, `GET /api/libraries/:id/episode-downloads`, `GET /api/podcasts/:id/downloads`, `GET /api/podcasts/:id/clear-queue`, `GET /api/users/online`, `GET /api/libraries/:id/matchall`) are fully ported: with nothing running, legacy and the no-op port give the same answer. Plan 3 owns the cron jobs that call Plan 2 services (`PlaybackSessionService.closeStaleOpenSessions`, `ShareRegistry.closeStaleOpenShareSessions`, session/API key cleanup) and the socket handlers `set_log_listener`/`remove_log_listener` that call A8's `LogSinks`.

## Branches, parallelism and merging

- **Wave 0, on sub-branches, in parallel:** S1 (`modernize/p2-s1-harness`), S2 (`…/p2-s2-fixture`), S3 (`…/p2-s3-http-helpers`). Disjoint files except `contract/README.md`, where S1 edits only the harness sections and S2 only the fixture counts and users line (separate hunks). S2 adds the `tagged` user to `contract/fixtures/users.ts`; S1 adds only the `tagged` actor plumbing, whose tests use a fake token map, so neither needs the other to compile or pass. Merge order S1, S2, S3. S2's last step (the first `tagged` cases) starts after S1 has merged, with `git merge feat/modernize-stack` into S2's branch.
- **Wave 1, sequential:** S4 (`…/p2-s4-scaffold`) after S1–S3 merge, then S5 (`…/p2-s5-items-model`), S6 (`…/p2-s6-access`), S7 (`…/p2-s7-feed-share-core`), each branched from `feat/modernize-stack` after the previous one merged (S6 needs S5's types; S7 needs S5's serializers and S6's `OpenPlaybackSession`). Merge order S4, S5, S6, S7.
- **Wave 2, in parallel:** A1–A8 on `modernize/p2-<area>` (`libraries`, `items`, `users-auth`, `playback`, `collections-feeds`, `podcasts`, `metadata`, `admin`), each branched from the head after S7, each in its own Herdr worktree (`scripts/worktree-setup.sh` provisions it). CI runs on every sub-branch push (`modernize/**`).
- **What an area touches.** Only its own files: the set below plus every file its area file's **Owns** block names (together, the complete list the coordinator checks): `server/src/routes/api/<area>.ts` and `server/src/areas/<area>.ts` (both pre-created by S4), its own `services/`, `serializers/`, `http/` and `lib/` files, `server/test/<area>/**`, `contract/cases/<area>*.ts` (auto-discovered, S1), `contract/cases/pending/<area>*.ts`, `contract/cases/pending/plan3/<area>.ts`, `contract/stubs/<area>.ts` (auto-discovered, S1; every key starts with `/<area>/`), and `server/porting/<area>.md` (its deviations table, pre-created by S4). It never edits `deps.ts`, `composition.ts`, `routes/api/index.ts`, `app.ts`, `contract/cases/index.ts`, `PORTING.md`, `server/package.json` or `bun.lock`: S4 already wired every area's service bag and router (startup work goes in the bag's `init()`), and S3 installed every dependency.
- **Context variables.** A module that sets a context variable declares it in its own `http/` file as an optional property, with Hono's module augmentation: `declare module 'hono' { interface ContextVariableMap { libraryItem?: LibraryItemExpanded } }`. Checked against the installed Hono 4.13.23 (`server/node_modules/hono/dist/types/context.d.ts:40, 69-81`: `c.get`/`c.set` accept `ContextVariableMap` keys next to `AppEnv['Variables']`, and `c.var` merges both). `AppEnv['Variables']` in `app.ts` is not edited by any Plan 2 task.
- **Route middleware.** Middleware on `:id` routes (`requireLibraryItem`, `requirePodcastItem`, the author/series loaders) is attached per route, as Plan 1 does (`routes/api/libraries.ts:21`: `router.get('/libraries/:id', requireLibraryAccess, …)`), never with a path-wide `router.use('/items/:id/*', …)`: routers share prefixes across the mount order (`/items/:id/play` is A4's, `/items/:id/match` and `/items/batch/quickmatch` are A7's), so a path-wide `use` in an earlier router would run for, or 404, a later router's routes.
- **Services take plain inputs.** A service method never takes the Hono `Context` (PORTING: services never import `app.ts` or `http/`). The route reads the request into plain values (`ClientInfo`, headers, query, cookies, `getRequestOrigin(c)`) and turns the service's result into the `Response`, as Plan 1's `createSessionTokens(user, client)` does.
- **Shared code found wrong or missing during an area.** The worker makes the fix in a separate commit whose subject starts `shared:`, touching only the shared file(s), and says so in its report. The coordinator cherry-picks that commit onto `feat/modernize-stack` at once and tells the other area workers to `git merge feat/modernize-stack` (never rebase: no force-push).
- **Merging an area.** After the area's task reviews pass and its CI is green, the coordinator merges it with `git merge --no-ff` in completion order, re-runs `bun contract/src/run.ts` and `cd server && bun test` on the merge, and pushes. Any conflict means a worker touched a file it should not have; the coordinator resolves it and records it.
- **Cross-area calls.** An area calls another area's code only through the bag interfaces S4 declares, read at request time (`c.get('deps').areas.<area>.fn(...)`, or `deps.areas` inside a service method), never while the bags are being built; so construction order never matters. Every function another area calls is listed in the owner's "Produces for other areas" block with its exact signature. Until the owner merges, the consumer writes its unit tests against a fake of that signature and keeps the contract cases that need it in `contract/cases/pending/<consumer>-needs-<owner>.ts`; F (or the consumer, once the owner merged) registers them. Code several areas need from the start is in S5–S7, not in an area.

Area merge order when several are ready together: A2 first (its item helpers are called by A1, A6 and A7), then A1, A3, A4, A5, A6, A7, A8. A consumer that finishes before its owner waits only for its `pending/<consumer>-needs-<owner>.ts` cases.

---

### Shared tasks S1–S7

In `2026-12-08-plan-2-shared.md`: S1 contract harness (case discovery, `pairGroup`, shards, stub server with per-area keys started on `{{stubOrigin}}`, media isolation, `<ORIGIN>`, `headerMasks`, `bodyMasks`, `oidc_session` ignored, the `tagged` actor plumbing), S2 fixture extension (the `tagged` user and its credentials, the first `tagged` cases), S3 HTTP helpers (`sendFile` with ranges, `pipeFile`, `zipResponse`, streamed uploads, `qsQuery` and its use in `requireLibraryAccess`, `safeFetch`, `cronValidate`, `originalHostPrefix`, mime, `PODCAST_DOWNLOAD_TIMEOUT`, every Plan 2 dependency), S4 Plan 3 ports + area scaffold (bags with `init()`) + `FilterDataCache` + email/notification settings accessors + the PORTING recipe rewrite, S5 library item model and serializers (+ `saveMetadataFile`, `podcastEpisodeToOldJSON*`), S6 item access, `requireLibraryItem`, permission where-clauses, the series/author filtered-items query (`getFilteredLibraryItems`, `getLibraryItemsForSeries`, `getForAuthor`), progress/session serializers, `userToOldJSONMinimal`, S7 feed core, share registry and share serializers, `removeMediaItemsFromPlaylists`, playlist serializer. Their Interfaces blocks are the contract every area codes against.

### Areas A1–A8

**Media in contract cases.** The committed fixture media (`contract/fixtures/media`: two mp3 parts of `Book 1`, `Book Solo/book.m4b` with chapters and `cover.jpg`, `Ebook Only/book.epub`, two podcast mp3) serves every file, Range, download, ebook, cover, share-track and feed-item case; S2 adds an author image. Cover and author-image resizing run the ffmpeg the harness passes (`FFMPEG_PATH`) on both servers. Remote resources (podcast feeds, cover URLs, custom providers, the OIDC provider) come from the S1 stub server. HLS needs a live transcode, so its success cases wait for Plan 3.

Each area file follows the same shape: inventory table, Interfaces it produces for other areas, tasks. Every area task follows the PORTING recipe (cases first, serializer key-order test, service, route, contract run, deviations file) and ends with: `bun contract/src/run.ts --case <prefix>` for each case-name prefix the area file lists → no diffs; `cd server && bun test` → pass; `bunx tsc --noEmit -p server` and `bunx tsc --noEmit -p contract` → clean (areas add `contract/cases` and `contract/stubs` TypeScript); commit. Cases for every actor including `tagged` on every read route, plus each 4xx the legacy handler can return.

| Area | File | Tasks | Pending files it owns |
|---|---|---|---|
| A1 Libraries | `2026-12-08-plan-2-libraries.md` | 4 | `contract/cases/pending/libraries.ts` (stats, filterdata, OPTIONS ×3, `limit[]`, mixed-case) |
| A2 Items | `2026-12-08-plan-2-items.md` | 5 | `pending/cors-cover.ts`, `pending/cover-trailing-slash.ts` |
| A3 Users & auth | `2026-12-08-plan-2-users-auth.md` | 5 | the "local auth disabled" contract case (new) |
| A4 Playback | `2026-12-08-plan-2-playback.md` | 4 | — |
| A5 Collections & feeds | `2026-12-08-plan-2-collections-feeds.md` | 3 | — |
| A6 Podcasts | `2026-12-08-plan-2-podcasts.md` | 3 | — |
| A7 Metadata | `2026-12-08-plan-2-metadata.md` | 3 | — |
| A8 Admin | `2026-12-08-plan-2-admin.md` | 4 | — |

### Task F: Close Plan 2

**Files:**
- Modify: `contract/cases/pending/**` (move every case whose route now exists into its area file; what is left is either Plan 3 (`pending/plan3/`) or a recorded deviation), `server/PORTING.md`, `server/porting/*.md`, `docs/superpowers/plans/2026-12-07-modernization-roadmap.md`, `.github/workflows/modernize-ci.yml` (shard count)

- [ ] **Step 1: Inventory check.** A script-free check: for every `this.router.<verb>(` line in `legacy/server/routers/ApiRouter.js`, `HlsRouter.js`, `PublicRouter.js`, the `/feed` and `/auth/openid*` routes, `grep` finds the route in `server/src/routes/**`. Record the list in the final report; any miss is a bug in the owning area.
- [ ] **Step 2: Pending sweep.** Each file left in `contract/cases/pending/` has a header comment naming why (Plan 3 port, or a deviations-file row). No pending case without one.
- [ ] **Step 3: CI time.** Read the last `contract` matrix run's slowest shard. Over 12 minutes → raise the shard count so the slowest is under 10, or add `pairGroup`s to the largest areas' mutating cases. Push; CI green.
- [ ] **Step 4: Roadmap.** Row 2 → done (date, head); "Carried from Plan 2" lists what Plan 3 picks up (ports to implement, pending/plan3 files, cron hooks, log listener socket events) and anything for Plan 5.
- [ ] **Step 5: Commit** `docs(roadmap): close plan 2`
