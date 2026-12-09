# Audiobookshelf fork: stack modernization (Bun + Hono + Drizzle, React) — Design

Status: approved 2026-12-07; frontend revised 2026-12-08 (Nuxt 4 → React; §4, §5.4), approved by owner · Date: 2026-12-07 · Branch/worktree: `feat/modernize-stack` (`../audiobookshelf-modernize`)

## 1. Intent

Move this independent Audiobookshelf fork off end-of-life, untyped tech (Vue 2 / Nuxt 2, Express 4, Sequelize, CommonJS JS)
onto a current, typed stack: **Bun + TypeScript** for the backend, **React + TypeScript** (Vite SPA, shadcn/ui, TanStack Query, Zustand) for the frontend.
Users (the owner first) must notice nothing except that it still works: same API, same data, same Docker deployment.

The fork is independent; staying mergeable with upstream `advplyr/audiobookshelf` is not a goal.

## 2. Goals, non-goals, anti-goals

**Goals**
- Backend rewritten in strict TypeScript on Bun, Hono, Drizzle ORM over `bun:sqlite`.
- Frontend rewritten in React + TypeScript as a static single-page app (client-side rendering only), feature-for-feature and with the **same look** as today's client.
- HTTP API (all ~207 `/api` routes + `/hls`, `/public`, `/auth`, `/feed`, `/login`, `/logout`, `/init`, `/status`) and Socket.IO protocol stay **wire-compatible**: same paths, status codes, JSON bodies (key order included where clients may depend on it), events and payloads. Official mobile apps and third-party clients keep working.
- Existing databases open and work unchanged.
- Ships as a multi-arch (amd64 + arm64) Linux Docker image, published to a public GHCR package from this repo.

**Non-goals**
- New features, API redesign, UI redesign.
- Upstream mergeability.
- Windows/`pkg` binaries, the Debian package (`build/linuxpackager`, `build/debian`), and the `npm run build-win` path. Docker is the only target. *(Coordinator's call; see §8.)*
- Server-side rendering, and therefore Next.js or any other server runtime for the frontend.
- The `REACT_CLIENT_PATH` mode (hosting upstream's experimental Next.js client in-process, `/internal-api` raw-body passthrough, upstream's `:v3` image). Dropped. *(Coordinator's call; see §8.)*

**Anti-goals (failure even if it "works")**
- Any schema change or data rewrite that stops the **legacy image** from opening a DB after the new server has used it. Rolling back to the old image must stay possible until the cutover is proven.
- macOS-specific code anywhere in the app or image (Homebrew paths, `.dylib`, `darwin` branches). Dev-only conveniences must be opt-in via env vars.
- Silent behaviour drift: a ported endpoint that "looks right" but isn't diffed against legacy.
- Weakening auth or security behaviour during the port.

## 3. Constraints and facts established

- **Runtime target:** Linux container, Alpine/musl. Spike (`docs/superpowers/spikes/2026-12-07-bun-hono-drizzle/REPORT.md`) passed on linux/arm64 native and linux/amd64 (QEMU) with `oven/bun:1.4.5-alpine` pinned by digest.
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

**Frontend:** the owner first chose Nuxt 4 (`ssr:false`); on 2026-12-08, before any frontend work started, the owner switched to a React rewrite (upstream is moving its client to React). The owner named React, shadcn/ui (latest), TanStack Query and a modern state-management library; Zustand, TanStack Router and the Vite build are coordinator's calls (§8).
| Option | Trade-off | Decision |
|---|---|---|
| **Own React SPA (Vite, shadcn/ui, TanStack Query/Router, Zustand)** | Static build served by the Bun server, one process in the container; every library choice ours; never tracks upstream's client | **Chosen by owner** |
| Fork upstream's `audiobookshelf-client-react` (Next.js 16, v0.2.0) | Inherits upstream progress, but needs a Node server at runtime, brings back the dropped `/internal-api` hosting mode, and uses none of the requested libraries (no shadcn, no TanStack Query, no state library), so merges would conflict anyway | Rejected |
| Nuxt 4 port | Least structural churn from Vue 2 | Superseded by the owner's switch |

Next.js is not needed: the client is already `ssr:false`/static, sits behind a login (no SEO), and the API is served directly by the Bun server. Look: **same look as today** (owner's decision): shadcn/ui components themed to the current palette and layouts, not shadcn's default design.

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
  client/             NEW frontend (React, Vite, TS)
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
- **Static & media:** `Bun.file` with a shared helper implementing Range (single range), 416, `If-Range`, `Last-Modified`, ETag/conditional GET. Frontend served from `client/dist` with SPA fallback at the base path.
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
- **Stack** (current majors, checked 2026-12-08; pin exact versions at Plan 4 start): React 19, Vite 8, TypeScript strict, Tailwind CSS 4, shadcn/ui (CLI 4; components copied into `client/src/components/ui`), TanStack Query 5, TanStack Router 1, Zustand 5, TanStack Virtual 3, `socket.io-client` 4, Vitest 5 + Testing Library. Built with Bun in the workspace; output `client/dist`.
- **Build and base path:** static SPA. Vite `base` and the router `basepath` come from `ROUTER_BASE_PATH` at build time (same build-time behaviour as today, default `/audiobookshelf`). Dev server proxies the same path list as today's Nuxt dev proxy to the backend on :3333. PWA via `vite-plugin-pwa` (same manifest and icons).
- **Same look:** layouts, bookshelf cards, player bar, modals, typography, icon font and dark palette match the legacy client. Legacy Tailwind theme (colours, spacing, fonts) is carried into the Tailwind 4 theme; shadcn components are themed through their CSS variables to that palette and restyled where a legacy component looks different. Each ported screen is compared side by side with legacy at the same window sizes (desktop and mobile widths). No new screens, flows or settings.
- **Routing:** TanStack Router with file-based routes mirroring `legacy/client/pages` (same URLs, params and query strings, so bookmarks and deep links keep working); Nuxt route middleware → `beforeLoad` guards (auth redirect to `/login`, admin-only pages).
- **Server state:** TanStack Query for everything fetched from the API (libraries, items, series, authors, collections, playlists, users, settings, stats). Query keys per API area; mutations invalidate or update the affected keys.
- **Client state:** Zustand stores for state that lives only in the browser: player/streaming session, current library and bookshelf view options, global UI (modals, selection, side rail), user preferences cached in localStorage as today. Each of the 7 legacy Vuex modules is mapped explicitly to Query keys and/or Zustand slices; the mapping is the first artefact of Plan 4.
- **HTTP:** one typed `fetch` wrapper reproducing the legacy axios plugin (auth header, 401 → single refresh with queued retries, skip for `/auth/refresh` and `/login`, same base URL rules). All Query functions use it.
- **Realtime:** a socket provider using `socket.io-client` directly (same `auth` event handshake). Socket events update the Query cache (`setQueryData`) or invalidate keys; player/presence events go to Zustand. The legacy `$on` event bus is replaced by these two paths; a tiny typed emitter only where neither fits.
- **Bookshelf performance:** legacy imperative card mounting (`Vue.extend` in `mixins/bookshelfCardsHelpers.js`, `LazyBookCard`, `LazyEpisodesTable`) → virtualised grid/rows with TanStack Virtual, same lazy page loading against the API. Checked against legacy on a large library (scroll smoothness, memory, request count).
- **Libraries:** `hls.js`, `epubjs`, `libarchive.js`, `pdfjs-dist`, `date-fns`, `cron-parser`, `fast-average-color` kept. `vue-toastification` → shadcn's toast (Sonner); `vuedraggable` → `@dnd-kit`; `v-click-outside` → primitives' built-in outside-click or a small hook; `trix` kept or replaced by a React rich-text editor (builder's call, same stored HTML). Upstream's React client (GPL-3.0, same licence) may be used as a reference or source for isolated pieces (e.g. reader integration, locale tooling); its architecture is not adopted.
- **i18n:** `strings/*.json` kept as is; a typed `useStrings()` hook with the same lookup and interpolation semantics as the legacy `$strings`/`$getString`, language in a Zustand store.
- **Chromecast:** `players/CastPlayer` and the cast plugin ported; receiver ID unchanged.
- **Auth flows:** local login, OIDC redirect login, token refresh and logout behave as today against the same endpoints.
- **Delivery:** big-bang with the rest of the rewrite (§5.7). The React app lives in the new `client/`; `legacy/client` stays untouched as reference and is what the legacy server keeps serving until cutover. During Plan 4 the app is developed and verified against the legacy server through the dev proxy, and against the new server once its areas land. Nothing ships to users before cutover.
- **Scope:** every route under `legacy/client/pages` and every modal, menu and player feature reachable from them, including rarely used admin pages (`config/*`, `batch`, `share`, …). A screen is dropped only if it is unreachable in legacy (no route or link reaches it), and each drop is a ledger ruling. *(Coordinator's call.)*
- **Look acceptance:** the bar is "a user switching between the two sees the same app": same layout, spacing, colours, typography, icons and states (hover, empty, loading, error) at desktop and mobile widths; pixel identity is not required. Each screen PR carries side-by-side screenshots (legacy vs new, same fixture data, automated with a headless browser) that the task reviewer checks; the owner spot-checks at cutover. *(Coordinator's call.)*
- **Tests:** behaviours asserted by the legacy Cypress component specs are carried into Vitest + Testing Library tests for the corresponding React components (behaviour, not Cypress mechanics), plus the smoke flows in §5.6. *(Coordinator's call.)*
- **Rich text:** `trix` is kept (framework-agnostic), so stored HTML stays byte-identical; no editor swap in this rewrite. **i18n:** `strings/*.json` files and their interpolation format are unchanged. *(Coordinator's calls; supersede the builder's-call wording above.)*
- **PWA on cutover:** the new service worker uses the same scope and URL as the legacy one so it replaces it, activates immediately (`skipWaiting`/`clientsClaim`) and clears legacy caches; a test proves a browser with the legacy SW installed lands on the new client after one reload. *(Coordinator's call.)*
- **Browsers:** Vite 8's default build target (modern evergreen browsers incl. current iOS Safari); no legacy-browser polyfills. The official mobile apps are native and unaffected. *(Coordinator's call; owner may name an older device that must keep working.)*
- **Chromecast testing:** the receiver app (hosted by Google Cast under the existing receiver ID) is untouched. Casting needs real hardware, so it is an owner-run check at cutover alongside the mobile-app test. *(Coordinator's call.)*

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
- **Frontend:** Vitest + Testing Library replacing Cypress component tests; visual side-by-side check per screen against legacy; a manual/automated smoke pass of main flows (login, browse shelf, play with progress sync, cast, upload, edit metadata incl. Storytel/D&R/Kitapyurdu match, podcast add/download, settings, OIDC login).
- **Rollback check:** after running the full contract suite against the new server, the legacy 2.38 server (a) opens the resulting DB (stamped 2.39.0) and passes a read-only subset, and (b) restores a backup created by the new server.
- **Platform check:** `grep` gate in CI for `homebrew|\.dylib|darwin|setCustomSQLite(` outside the db bootstrap.

### 5.7 Cutover (done criteria)
Contract + socket suites green for every endpoint; frontend smoke pass green; Docker image built and smoke-tested on both arches; `2.38.0` legacy image published to GHCR; owner runs the new image against a copy of their real data **and tests the official mobile apps and Chromecast themselves** (owner-run, outside the plan's automated scope); then `legacy/` is deleted, the old Dockerfile replaced, and the branch merged to `master` and released as `v2.39.0`.

### 5.8 Master during the rewrite (owner's decision)
`master` is **frozen for features** while the rewrite runs, so `legacy/` stays a stable parity oracle. Allowed on `master`: security fixes (including ones pulled from upstream) and CI/publishing changes. Each security fix landing on `master` is copied into `legacy/` on the branch, ported into the new code by the owner of that area, and covered by a contract re-run.

## 6. Execution shape (for the plan, not binding)
Coordinator in the main checkout; worker agents in Herdr-managed worktrees (auto-provisioned by `scripts/worktree-setup.sh`). Rough order: (1) skeleton: workspace, layout move, config, db bootstrap, Drizzle schema + serializers, auth, header parity, contract harness and fixture DB; (2) backend areas in parallel by router area; (3) frontend port in parallel against the legacy server; (4) sockets, background services, Docker; (5) full parity and cutover.

## 7. Left to the builder
Per-area module boundaries; keep vs replace bundled `fluentFfmpeg`; exact React replacement libraries within §5.4 (e.g. `trix`, form handling, shadcn primitive base); component structure; fixture data contents; contract allow-list entries (each one justified).

## 8. Coordinator's calls (owner to confirm)
1. Docker is the only distribution; Windows `pkg` and Debian packaging dropped.
2. New server refuses DBs (and backup restores) older than the v2.35.0 schema (upgrade via last legacy image first) instead of porting the 15 legacy migrations.
3. Runtime image stays root until after cutover.
4. OIDC session state moves from `express-session` to signed cookies.
5. Legacy code moved into `legacy/` in-branch as reference; deleted at cutover.
6. Cypress replaced by Vitest + Testing Library.
7. New server version is 2.39.0 (stays on 2.x for mobile-app compatibility).
8. Backups made by the new server must restore on the legacy image during the rollback window.
9. `REACT_CLIENT_PATH` / Next.js client hosting dropped.
10. Frontend state library: Zustand (small, hook-based, no provider boilerplate; server data lives in TanStack Query, so the client store stays small).
11. Frontend routing: TanStack Router (typed routes and search params, same TanStack family as Query); React Router 7 would also work.
12. Frontend build: Vite SPA to `client/dist`, no framework server (Next.js not needed; see §4).
