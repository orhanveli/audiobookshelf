# Audiobookshelf fork: stack modernization (Bun + Hono + Drizzle, Nuxt 4) — Design

Status: draft for approval · Date: 2026-12-07 · Branch/worktree: `feat/modernize-stack` (`../audiobookshelf-modernize`)

## 1. Intent

Move this independent Audiobookshelf fork off end-of-life, untyped tech (Vue 2 / Nuxt 2, Express 4, Sequelize, CommonJS JS)
onto a current, typed stack: **Bun + TypeScript** for the backend, **Nuxt 4 (Vue 3) + TypeScript** for the frontend.
Users (the owner first) must notice nothing except that it still works: same API, same data, same Docker deployment.

The fork is independent; staying mergeable with upstream `advplyr/audiobookshelf` is not a goal.

## 2. Goals, non-goals, anti-goals

**Goals**
- Backend rewritten in strict TypeScript on Bun, Hono, Drizzle ORM over `bun:sqlite`.
- Frontend ported to Nuxt 4 + Vue 3, TypeScript, client-side rendering only.
- HTTP API (all ~207 `/api` routes + `/hls`, `/public`, `/auth`, `/feed`, `/login`, `/logout`, `/init`, `/status`) and Socket.IO protocol stay **wire-compatible**: same paths, status codes, JSON bodies (key order included where clients may depend on it), events and payloads. Official mobile apps and third-party clients keep working.
- Existing databases open and work unchanged.
- Ships as a multi-arch (amd64 + arm64) Linux Docker image, published to a public GHCR package from this repo.

**Non-goals**
- New features, API redesign, UI redesign.
- Upstream mergeability.
- Windows/`pkg` binaries, the Debian package (`build/linuxpackager`, `build/debian`), and the `npm run build-win` path. Docker is the only target. *(Coordinator's call; see §8.)*
- Server-side rendering.
- The `REACT_CLIENT_PATH` mode (hosting upstream's experimental Next.js client in-process, `/internal-api` raw-body passthrough, upstream's `:v3` image). Dropped. *(Coordinator's call; see §8.)*

**Anti-goals (failure even if it "works")**
- Any schema change or data rewrite that stops the **legacy image** from opening a DB after the new server has used it. Rolling back to the old image must stay possible until the cutover is proven.
- macOS-specific code anywhere in the app or image (Homebrew paths, `.dylib`, `darwin` branches). Dev-only conveniences must be opt-in via env vars.
- Silent behaviour drift: a ported endpoint that "looks right" but isn't diffed against legacy.
- Weakening auth or security behaviour during the port.

## 3. Constraints and facts established

- **Runtime target:** Linux container, Alpine/musl. Spike (`spike/REPORT.md`) passed on linux/arm64 native and linux/amd64 (QEMU) with `oven/bun:1.4.5-alpine` pinned by digest.
- **SQLite on Bun/Linux** is statically linked (3.54.1) with extension loading enabled; the musl `libnusqlite3.so` (mikiher/nunicode-sqlite v1.2) loads via `NUSQLITE3_PATH` and provides `unaccent()` + Unicode `lower()`/`upper()` used by search and sorting. `Database.setCustomSQLite` is called only when `SQLITE_CUSTOM_LIB_PATH` is set (macOS dev).
- **DB shape (Sequelize legacy):** 26 tables, 306 columns, 48 indexes, 27 FKs. Declared types `UUID`/`JSON`/`DATETIME` have NUMERIC affinity but hold TEXT. Dates are strings `'YYYY-MM-DD HH:MM:SS.SSS +00:00'`. Booleans are `TINYINT(1)`. 7 indexes use `COLLATE NOCASE`. `mediaItemId` + `mediaItemType` are polymorphic (book | podcastEpisode), no FK. Migrations are tracked in the `migrationsMeta` table (Umzug, `version`/`maxVersion`): 15 migrations, v2.15.0 … v2.35.0. **v2.35.0 is the last schema change**, so DBs stamped 2.35.0–2.38.x share the current schema.
- **Auth today:** Passport (`passport-jwt`, OIDC via `openid-client` v5), JWT HS256/384/512 with secret from `JWT_SECRET_KEY` or `settings['server-settings'].tokenSecret`; access + refresh tokens; API keys (`type:'api'`); token accepted from Bearer header or `?token=`; `express-session` used for the OIDC flow; `express-rate-limit` on auth.
- **Implicit Express behaviour to reproduce:** `content-security-policy: frame-ancestors 'self'`, `referrer-policy: no-referrer`, `application/json; charset=utf-8`, weak ETags + conditional GET, Range/`If-Range`/`Last-Modified` on static and media files.
- **Socket.IO:** two mount paths (`/socket.io/` legacy and `${ROUTER_BASE_PATH}/socket.io/`), auth via the `auth` event payload (not headers). `@socket.io/bun-engine` 0.1.x works for both paths and both transports; handlers get no Node `IncomingMessage`, so `socket.request` users must be rewritten.
- **Frontend today:** Nuxt 2.18, `ssr:false`, static `generate`, router base `ROUTER_BASE_PATH` (default `/audiobookshelf`), 226 `.vue` files, 7 Vuex modules, Tailwind v4, Cypress component tests. Vue 2-only APIs in use: `$axios` (112 files), `$store` (149), `$on` event bus (38), `$set`/`$delete` (32), `.sync` (11), component `v-model` (110), `Vue.extend` imperative mounting (bookshelf cards, episode rows, card menus — perf-critical).
- **Tests today:** 49 mocha/chai files, 33 use sinon/proxyquire; 502 passing.

## 4. Approaches considered

**Backend framework**
| Option | Trade-off | Decision |
|---|---|---|
| NestJS on Bun | DI/decorators the owner likes, but runs only through Bun's Node compat, `@nestjs/platform-ws` broken on Bun, and every controller would be restructured into modules | Rejected |
| **Hono on `Bun.serve`** | Express-like routing/middleware → controllers port almost line for line; native Bun; runtime-portable; needs Passport replaced | **Chosen by owner** |
| Elysia | Most Bun-native, but chained schema-first style = full rewrite of every route, Bun-only | Rejected |
| Express 5 on Bun compat | Least work, but not a modernization | Rejected |

**Data layer:** raw `bun:sqlite` vs **Drizzle on `bun:sqlite`** → owner chose Drizzle (typed queries, schema in TS).

**Frontend:** Vue 3 + Vite SPA vs **Nuxt 4 (`ssr:false`)** vs React rewrite → owner chose Nuxt 4 (keeps file routing, auto-imports, plugin structure; least structural churn).

**Migration strategy**
| Option | Trade-off | Decision |
|---|---|---|
| Two processes, new server proxies unported routes to legacy | Splits in-memory state (sockets, playback sessions, download queues, cron, caches): legacy events never reach clients on the new server | Rejected |
| Both in one Bun process, Hono first then Express fallback | Ships incrementally, but temporary glue, two DB layers on one file, second socket cutover, unproven `sqlite3` native module under Bun | Rejected |
| **Rewrite on the branch, single cutover, legacy as contract oracle** | Nothing ships until done; long-lived branch. Cleanest code, perfect parity oracle, parallelizable | **Chosen by owner** |

## 5. Design (decided parts)

### 5.1 Repository layout (during the rewrite)
```
/                     Bun workspace root (package.json workspaces: server, client)
  server/             NEW backend (TS, Bun, Hono, Drizzle)
  client/             NEW frontend (Nuxt 4, TS)
  legacy/             old code, read-only reference, deleted at cutover
    server/ index.js prod.js test/ client/ package.json ...
  contract/           parity test suite (see 5.6)
  Dockerfile          new image
```
Legacy code is moved with `git mv` in the first commit so porters can read it in-tree. The legacy server used as the oracle runs from `legacy/` under Node 24 (or from a `master` checkout). Backend and frontend remain **separate apps** as today; the backend serves the built frontend statically.

### 5.2 Backend architecture
- **HTTP:** Hono app on `Bun.serve`. One router module per legacy controller area (libraries, items, users, me, podcasts, …), mounted under `${ROUTER_BASE_PATH}/api` etc. Base-path normalisation behaves like legacy `Server.js` (requests without the prefix are rewritten to include it).
- **Structure:** legacy singleton managers become typed service classes, constructed once in a composition root and passed via constructor parameters (no DI container). Controllers become thin Hono handlers calling services. Shared middleware: auth, permission checks (`LibraryController.middleware` equivalents), API cache, rate limit, header parity.
- **Header parity middleware:** `secureHeaders` configured to emit exactly legacy's CSP/referrer headers, `etag()` (weak), JSON responses with `charset=utf-8`.
- **Static & media:** `Bun.file` with a shared helper implementing Range (single range), 416, `If-Range`, `Last-Modified`, ETag/conditional GET. Frontend served from `client/.output/public` with SPA fallback at the base path.
- **Realtime:** Socket.IO 4 via `@socket.io/bun-engine`, both mount paths, one shared Bun `websocket` handler, `idleTimeout` from `engine.handler()`. `SocketAuthority` ported as a service; anything reading `socket.request` rewritten.
- **Auth:** Passport removed. JWT via `jose` (same algorithms, secret source, claims, `ignoreExpiration` + manual checks, refresh rotation, API-key branch incl. deactivating expired keys). Token from Bearer header or `?token=`. OIDC via `openid-client` v6 (major API change from v5; same flows, same redirect URIs and settings). OIDC state that lived in `express-session` moves to signed, short-lived HttpOnly cookies (no server session store). Rate limiting on the same endpoints with the same limits.
- **Outbound HTTP:** axios replaced by `fetch`. SSRF protection (`ssrf-req-filter` today) reimplemented as a fetch wrapper that resolves the host and rejects private/loopback/link-local addresses, applied everywhere legacy applies it (podcast feeds, covers, metadata providers, custom providers).
- **Background work:** cron (CronManager), TaskManager, PodcastManager downloads, Watcher, scanner, backups, AbMerge, ffmpeg/ffprobe (bundled `libs/fluentFfmpeg` kept or replaced by direct `Bun.spawn`, builder's call) ported to services; behaviour unchanged.
- **Config:** env vars as today (`CONFIG_PATH`, `METADATA_PATH`, `PORT`, `HOST`, `ROUTER_BASE_PATH`, `NUSQLITE3_PATH`, `FFMPEG_PATH`, `FFPROBE_PATH`, `JWT_SECRET_KEY`, …) plus optional `SQLITE_CUSTOM_LIB_PATH` (macOS dev only). Validated at startup with a typed config module.

### 5.3 Data layer
- Drizzle schema in `server/src/db/schema/*.ts`, **hand-maintained**, seeded from `drizzle-kit pull` and corrected:
  - UUID → `text()`; JSON → `text({ mode: 'json' }).$type<T>()` (tolerant of numeric-affinity values); dates → a `customType` that reads and writes the exact Sequelize string format; `TINYINT(1)` → boolean custom type writing `0/1`.
  - NOCASE collation preserved in queries that relied on it (explicit `sql\`... COLLATE NOCASE\``), indexes untouched.
  - Polymorphic `mediaItemId/mediaItemType` handled with explicit helpers, not Drizzle relations.
- **No schema changes** until after cutover (anti-goal). The new server opens a DB only if `migrationsMeta.version` is ≥ 2.35.0 (the last schema migration) and ≤ its own version; older DBs get a clear error telling the user to start the last legacy image once first. *(Coordinator's call; see §8.)*
- **Version:** the new server is **2.39.0** — it continues the 2.x line so mobile apps' feature gating on `serverVersion` is unchanged. It reports it everywhere legacy does (`/status` `serverVersion`, socket `init`, backup `details`, `migrationsMeta.version`/`maxVersion`) and writes `migrationsMeta` exactly like legacy `MigrationManager` would for a no-schema-change release, so legacy 2.38 takes its no-op "down" path on rollback (verified by the rollback check).
- **Backups:** format unchanged. Restoring a backup whose DB is older than the v2.35.0 schema is refused at apply time with a clear error (same rule as above). Backups made by the new server must restore on the legacy 2.38 image (part of the rollback check).
- **Fresh install:** a baseline SQL file containing the exact DDL of a legacy 2.38 DB (from `sqlite_master`) plus the `migrationsMeta` rows, applied when the DB is empty.
- **Future migrations** (post-cutover) use a small runner on the same `migrationsMeta` table; Drizzle-kit generated diffs are never applied to existing DBs without review.
- `drizzle-kit` needs `@libsql/client` as a **dev** dependency only; runtime is `bun:sqlite`. Production install uses `bun install --production --omit=peer`.
- Serialization: every model's legacy `toOldJSON`/`toJSON`/`toJSONExpanded`/`toJSONMinified` reproduced as explicit serializer functions with the same key order.

### 5.4 Frontend architecture
- Nuxt 4, `ssr: false`, `nuxt generate` → static `.output/public`, `app.baseURL` from `ROUTER_BASE_PATH` (same build-time behaviour as today), dev proxy to the backend on :3333 for the same path list.
- TypeScript, `<script setup>` where a component is touched substantially; Options API allowed where a mechanical port is cleaner (pragmatic, builder's call per component).
- State: Vuex modules → Pinia stores (`@pinia/nuxt`), one per legacy module.
- HTTP: `$axios` → a `$api` wrapper on `$fetch`/ofetch reproducing the legacy axios plugin (auth header, 401 → single refresh with queued retries, skip for `/auth/refresh` and `/login`).
- Realtime: `nuxt-socket-io` → a client plugin using `socket.io-client` directly.
- Event bus: `mitt`. `$set`/`$delete` removed. `.sync` → `v-model:prop`. Component `v-model` → `modelValue`/`update:modelValue`.
- Imperative card mounting (`Vue.extend` in `mixins/bookshelfCardsHelpers.js`, `LazyBookCard`, `LazyEpisodesTable`) → `createVNode` + `render` into the shelf containers, keeping the lazy/virtualised bookshelf performance characteristics. Performance checked against legacy on a large library.
- Libraries: Tailwind v4 via `@tailwindcss/vite`; PWA via `@vite-pwa/nuxt`; `vue-toastification` → its Vue 3 version or an equivalent; `vuedraggable` → Vue 3 equivalent; `v-click-outside` → `@vueuse/core` `onClickOutside`; `@teckel/vue-pdf` (Vue 2) → Vue 3 PDF component or `pdfjs-dist` directly; `epubjs`, `hls.js`, `libarchive.js`, `trix`, `date-fns`, `cron-parser`, `fast-average-color` kept. Exact replacements are the builder's call, verified with current docs.
- i18n: existing custom `$strings` plugin and `strings/*.json` kept as is (ported to Nuxt 4 plugin form).
- Chromecast: `players/CastPlayer` and the cast plugin ported; receiver ID unchanged.

### 5.5 Docker
- Multi-stage: client build (Bun) → server deps (`bun install --production --omit=peer --frozen-lockfile`) → nusqlite3 musl `.so` per `TARGETPLATFORM` → runtime `oven/bun:<1.4.x>-alpine@sha256:<digest>` + `apk add ffmpeg`.
- `NODE_ENV=production`. Same volumes (`/config`, `/metadata`), same port and env names as today.
- Runs as **root** like the current image, so existing volume ownership keeps working; non-root is a post-cutover change. *(Coordinator's call; see §8.)*
- Built and smoke-tested for linux/amd64 and linux/arm64.

### 5.5.1 Publishing (owner's decision)
- **GitHub Actions → public GHCR** package `ghcr.io/orhanveli/audiobookshelf`, multi-arch (amd64 + arm64), built with buildx, `GITHUB_TOKEN` with `packages: write` only (no long-lived secrets). Package visibility set to public.
- Upstream's workflows are gated on `advplyr/audiobookshelf` and stay untouched/disabled; the fork gets its own workflow.
- Tags: `vX.Y.Z` + `X.Y` from version tags, `latest` from the newest release, `edge` from `master`.
- **Before the rewrite merges**, the current legacy code is published as `ghcr.io/orhanveli/audiobookshelf:2.38.0`. That is the rollback target. The workflow is added to `master` first (CI-only change, allowed under the freeze), so the legacy image exists before cutover.

### 5.6 Verification
- **Contract suite (`contract/`)**: runs the same request list against legacy (Node, `legacy/`) and new (Bun) servers, each on its own copy of a fixture DB plus a fixture media folder (books, podcasts, multiple users with different permissions, API key, shares, playlists/collections, RSS feed). Compares status, JSON body (byte-exact unless an endpoint is on a documented allow-list of nondeterministic fields like timestamps/ids), and headers that matter. Mutating endpoints compared by response and by resulting DB rows.
- **Socket contract:** scripted clients assert the same events/payloads for auth, scans, playback progress, user presence, item updates.
- **Unit tests:** `bun test`; legacy mocha tests ported where they test behaviour, rewritten where they mocked Sequelize internals.
- **Frontend:** Vitest + `@nuxt/test-utils` replacing Cypress component tests; a manual/automated smoke pass of main flows (login, browse shelf, play with progress sync, cast, upload, edit metadata incl. Storytel/D&R/Kitapyurdu match, podcast add/download, settings, OIDC login).
- **Rollback check:** after running the full contract suite against the new server, the legacy 2.38 server (a) opens the resulting DB (stamped 2.39.0) and passes a read-only subset, and (b) restores a backup created by the new server.
- **Platform check:** `grep` gate in CI for `homebrew|\.dylib|darwin|setCustomSQLite(` outside the db bootstrap.

### 5.7 Cutover (done criteria)
Contract + socket suites green for every endpoint; frontend smoke pass green; Docker image built and smoke-tested on both arches; `2.38.0` legacy image published to GHCR; owner runs the new image against a copy of their real data **and tests the official mobile apps themselves** (owner-run, outside the plan's automated scope); then `legacy/` is deleted, the old Dockerfile replaced, and the branch merged to `master` and released as `v2.39.0`.

### 5.8 Master during the rewrite (owner's decision)
`master` is **frozen for features** while the rewrite runs, so `legacy/` stays a stable parity oracle. Allowed on `master`: security fixes (including ones pulled from upstream) and CI/publishing changes. Each security fix landing on `master` is copied into `legacy/` on the branch, ported into the new code by the owner of that area, and covered by a contract re-run.

## 6. Execution shape (for the plan, not binding)
Coordinator in the main checkout; worker agents in Herdr-managed worktrees (auto-provisioned by `scripts/worktree-setup.sh`). Rough order: (1) skeleton: workspace, layout move, config, db bootstrap, Drizzle schema + serializers, auth, header parity, contract harness and fixture DB; (2) backend areas in parallel by router area; (3) frontend port in parallel against the legacy server; (4) sockets, background services, Docker; (5) full parity and cutover.

## 7. Left to the builder
Per-area module boundaries; keep vs replace bundled `fluentFfmpeg`; exact Vue 3 replacement libraries; Options vs Composition API per component; fixture data contents; contract allow-list entries (each one justified).

## 8. Coordinator's calls (owner to confirm)
1. Docker is the only distribution; Windows `pkg` and Debian packaging dropped.
2. New server refuses DBs (and backup restores) older than the v2.35.0 schema (upgrade via last legacy image first) instead of porting the 15 legacy migrations.
3. Runtime image stays root until after cutover.
4. OIDC session state moves from `express-session` to signed cookies.
5. Legacy code moved into `legacy/` in-branch as reference; deleted at cutover.
6. Cypress replaced by Vitest + `@nuxt/test-utils`.
7. New server version is 2.39.0 (stays on 2.x for mobile-app compatibility).
8. Backups made by the new server must restore on the legacy image during the rollback window.
9. `REACT_CLIENT_PATH` / Next.js client hosting dropped.
