# Plan 1: Backend Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Bun + Hono + Drizzle server that opens existing legacy DBs, authenticates exactly like legacy, serves `/status`, `/ping`, `/healthcheck`, `/init`, `/login`, `/auth/refresh`, `/logout`, `GET /api/libraries` and `GET /api/libraries/:id` byte-identical to legacy, proven by a contract suite that runs both servers side by side in CI.

**Architecture:** Legacy code moves to `legacy/` (still runnable as the oracle). A new `server/` Bun workspace has typed config, a SQLite bootstrap with a schema-version gate and baseline DDL, a hand-curated Drizzle schema with Sequelize-compatible column types, services wired in a composition root, and a Hono app with header-parity middleware. `contract/` builds a fixture DB by driving the legacy server, then replays request cases against both servers and diffs them.

**Tech Stack:** Bun 1.4.x, TypeScript (strict), Hono 4, `drizzle-orm` + `drizzle-kit` (dev, with `@libsql/client` dev-only), `bun:sqlite`, `jose`, `bun test`. Legacy oracle on Node 24.

**Spec:** `docs/superpowers/specs/2026-12-07-stack-modernization-design.md` (§3, §5.1–5.3, §5.6). Spike evidence: `docs/superpowers/spikes/2026-12-07-bun-hono-drizzle/REPORT.md`.

## Global Constraints
- Server version string `2.39.0` (`server/package.json` `version`, exported as `SERVER_VERSION`).
- No macOS-specific code: no Homebrew paths, `.dylib`, or `process.platform === 'darwin'` branches. `Database.setCustomSQLite` is called only when `SQLITE_CUSTOM_LIB_PATH` is set.
- Env names unchanged from legacy: `PORT` (default 3333), `HOST`, `CONFIG_PATH` (default `./config`), `METADATA_PATH` (default `./metadata`), `ROUTER_BASE_PATH` (default `/audiobookshelf`), `NUSQLITE3_PATH`, `FFMPEG_PATH`, `FFPROBE_PATH`, `JWT_SECRET_KEY`, `ACCESS_TOKEN_EXPIRY` (s, default 3600), `REFRESH_TOKEN_EXPIRY` (s, default 2592000), `SQLITE_MMAP_SIZE`, `SQLITE_CACHE_SIZE`, `SQLITE_TEMP_STORE`, `SOURCE`, `ALLOW_IFRAME`. New: `SQLITE_CUSTOM_LIB_PATH` (optional, macOS dev only).
- DB file: `${CONFIG_PATH}/absdatabase.sqlite`. **No schema changes** to existing DBs. Accept `migrationsMeta.version` ≥ `2.35.0` and ≤ `SERVER_VERSION`.
- Dates are read and written as Sequelize strings `YYYY-MM-DD HH:MM:SS.SSS +00:00`. Booleans as `0/1`. JSON columns as TEXT.
- Response parity with legacy: `content-security-policy: frame-ancestors 'self'` (omitted when `ALLOW_IFRAME` is set — check legacy `Server.js`), `referrer-policy: no-referrer`, JSON `content-type: application/json; charset=utf-8`, weak ETag + 304 on `If-None-Match`.
- Production installs use `bun install --production --omit=peer --frozen-lockfile`.
- Every ported handler's behaviour comes from reading the legacy source in `legacy/server/`; when this plan and legacy disagree, legacy wins, and the plan gets a note.

## Review Focus
- **Token from `?token=` query** (used by audio/cover URLs in clients): must authenticate exactly like the Bearer header. Pinned in Task 8.
- **Expired access token + valid refresh cookie / `x-refresh-token` header** (mobile apps use the header): `/auth/refresh` must rotate and return the same payload shape. Pinned in Task 8.
- **Request without the base path prefix** (`/api/libraries` vs `/audiobookshelf/api/libraries`): legacy rewrites it to include the prefix; so must the new server. Pinned in Task 7.
- **Non-admin user with `accessAllLibraries: false`** sees only `librariesAccessible`; an empty list means no libraries. Pinned in Task 9.
- **A DB at 2.35.0–2.38.x with JSON columns holding bare numbers / NULL**: the JSON column type must not throw. Pinned in Task 4.

---

### Task 1: Move legacy code into `legacy/`, keep it runnable

**Files:**
- Move (`git mv`): `server/`, `client/`, `test/`, `index.js`, `prod.js`, `package.json`, `package-lock.json`, `tsconfig.server.json`, `eslint.config.mjs`, `Dockerfile`, `docker-compose.yml`, `docker-template.xml`, `build/`, `custom-metadata-provider-specification.yaml`, `docs/` API docs (only the OpenAPI/`docs/` content that belongs to legacy; **not** `docs/superpowers/`) → `legacy/…`
- Modify: `.gitignore` (mirror legacy ignores under `legacy/`), `.worktreeinclude` (add `legacy/dev.js` if the legacy dev setup needs it), `CLAUDE.md` (layout note)

- [ ] **Step 1: Move files** with `git mv`, preserving history. `.github/` stays at the root.
- [ ] **Step 2: Verify legacy builds and its tests pass from its new home**

Run: `cd legacy && npm ci && npm test`
Expected: mocha summary `502 passing` (same as before the move).
- [ ] **Step 3: Verify legacy runs** against a scratch copy of `config/`:

Run: `cd legacy && npm run build:server && CONFIG_PATH=/tmp/abs-legacy/config METADATA_PATH=/tmp/abs-legacy/metadata PORT=3333 node dist-server/index.js` then `curl -s localhost:3333/audiobookshelf/status`
Expected: JSON with `"serverVersion":"2.38.0"`.
- [ ] **Step 4: Commit** `refactor: move legacy app into legacy/`

### Task 2: Bun workspace, server package, typed config

**Files:**
- Create: `package.json` (root, `"workspaces": ["server", "contract"]`, `private: true`), `server/package.json` (`name: @abs/server`, `version: 2.39.0`, `type: module`), `server/tsconfig.json` (strict, `verbatimModuleSyntax`, `types: ["bun"]`), `server/src/version.ts`, `server/src/config.ts`, `server/test/config.test.ts`

**Interfaces:**
- Produces: `SERVER_VERSION: string` (`server/src/version.ts`, read from `server/package.json`)
- Produces: `interface AppConfig { port: number; host?: string; configPath: string; metadataPath: string; routerBasePath: string; dbPath: string; nusqlite3Path?: string; sqliteCustomLibPath?: string; ffmpegPath?: string; ffprobePath?: string; jwtSecretKey?: string; accessTokenExpiry: number; refreshTokenExpiry: number; sqlitePragmas: { mmap_size?: string; cache_size?: string; temp_store?: string }; source: string; allowIframe: boolean }`
- Produces: `loadConfig(env: Record<string, string | undefined>): AppConfig` — throws `ConfigError` with the variable name on invalid numbers.

- [ ] **Step 1: Write failing tests** `server/test/config.test.ts`:
  - `loadConfig({})` → `port 3333`, `routerBasePath '/audiobookshelf'`, `accessTokenExpiry 3600`, `refreshTokenExpiry 2592000`, `dbPath` ends with `config/absdatabase.sqlite`, `sqliteCustomLibPath undefined`.
  - `ROUTER_BASE_PATH: ''` → `''`; `ROUTER_BASE_PATH: 'abs/'` → normalised like legacy `normalizeBasePath` (read `legacy/server/Server.js` and port its exact rules).
  - `ACCESS_TOKEN_EXPIRY: 'abc'` → falls back to `3600` (legacy uses `parseInt(...) || default`); `PORT: 'abc'` → throws `ConfigError` naming `PORT`.
- [ ] **Step 2: Run** `cd server && bun test test/config.test.ts` → FAIL (module not found).
- [ ] **Step 3: Implement** `config.ts` and `version.ts`.
- [ ] **Step 4: Run** → PASS. `bunx tsc --noEmit -p server` → no errors.
- [ ] **Step 5: Commit** `feat(server): bun workspace and typed config`

### Task 3: SQLite bootstrap, version gate, baseline DDL

**Files:**
- Create: `server/src/db/sqlite.ts`, `server/src/db/schema-version.ts`, `server/src/db/baseline.sql`, `server/scripts/dump-baseline.ts`, `server/test/db/sqlite.test.ts`, `server/test/fixtures/db-2.34.sqlite`, `server/test/fixtures/db-2.38.sqlite`

**Interfaces:**
- Consumes: `AppConfig`, `SERVER_VERSION`
- Produces: `openSqlite(cfg: AppConfig): Database` — calls `Database.setCustomSQLite` only if `cfg.sqliteCustomLibPath`; opens `cfg.dbPath` (creating the dir); applies `cfg.sqlitePragmas` exactly like legacy `Database.js` (allow-list, log on failure, don't throw); loads `cfg.nusqlite3Path` with `loadExtension` when set; runs `PRAGMA foreign_keys = ON` only if legacy does (check `legacy/server/Database.js` and Sequelize sqlite dialect defaults; record the finding in a comment).
- Produces: `class SchemaVersionError extends Error { dbVersion: string | null }`
- Produces: `assertSchemaVersion(sqlite: Database, serverVersion: string): void` — reads `migrationsMeta` (`key='version'`); throws `SchemaVersionError` when < `2.35.0`, > `serverVersion`, or the table is missing on a non-empty DB. Message tells the user to start the last legacy image (`ghcr.io/orhanveli/audiobookshelf:2.38.0`) once to upgrade.
- Produces: `applyBaselineIfEmpty(sqlite: Database, serverVersion: string): boolean` — if the DB has no tables, executes `baseline.sql` in a transaction and writes `migrationsMeta` rows (`version`, `maxVersion`) the way legacy `MigrationManager` does on a fresh install (read it); returns true when applied.
- Produces: `stampVersion(sqlite: Database, serverVersion: string): void` — updates `migrationsMeta` `version`/`maxVersion` exactly as legacy `MigrationManager` does when moving up with no migrations to run.

- [ ] **Step 1: Create the baseline.** `server/scripts/dump-baseline.ts` reads `sqlite_master` (tables, indexes, triggers; skip `sqlite_%`) from a fresh legacy 2.38 DB (start legacy once on an empty `CONFIG_PATH`, stop it) and writes `baseline.sql` in dependency order. Commit both. Also create the two test fixture DBs (2.38 = that fresh DB; 2.34 = copy with `migrationsMeta.version` set to `2.34.0`).
- [ ] **Step 2: Write failing tests** `server/test/db/sqlite.test.ts`:
  - `assertSchemaVersion` passes for the 2.38 fixture; throws `SchemaVersionError` with `dbVersion '2.34.0'` for the 2.34 fixture; throws for a DB stamped `2.40.0`.
  - `applyBaselineIfEmpty` on a fresh temp file → true; then the `sqlite_master` table/index list equals the 2.38 fixture's (normalised SQL text); a second call → false.
  - `stampVersion` on a copy of the 2.38 fixture → `migrationsMeta` rows equal what legacy writes (`version: 2.39.0`, `maxVersion: 2.39.0`).
  - With `NUSQLITE3_PATH` set: `select unaccent('Öğretmen Duyşen')` → `Ogretmen Duysen`; `select lower('ÖĞRETMEN')` → `öğretmen`. Use `test.skipIf(!process.env.NUSQLITE3_PATH)`.
- [ ] **Step 3: Run** `cd server && bun test test/db` → FAIL.
- [ ] **Step 4: Implement** `sqlite.ts`, `schema-version.ts`.
- [ ] **Step 5: Run** → PASS (run once with `NUSQLITE3_PATH` + `SQLITE_CUSTOM_LIB_PATH` on macOS dev; CI runs it on Linux in Task 10).
- [ ] **Step 6: Commit** `feat(server): sqlite bootstrap with schema-version gate and baseline`

### Task 4: Drizzle column types and schema for all 26 tables

**Files:**
- Create: `server/drizzle.config.ts`, `server/src/db/types.ts`, `server/src/db/schema/<table>.ts` (one per legacy model: apiKeys, authors, books, bookAuthors, bookSeries, collections, collectionBooks, customMetadataProviders, devices, feeds, feedEpisodes, libraries, libraryFolders, libraryItems, mediaItemShares, mediaProgresses, playbackSessions, playlists, playlistMediaItems, podcasts, podcastEpisodes, series, sessions, settings, users, migrationsMeta), `server/src/db/schema/index.ts`, `server/src/db/index.ts`, `server/test/db/types.test.ts`, `server/test/db/schema-coverage.test.ts`

**Interfaces:**
- Produces (`types.ts`):
  - `sequelizeDate(name: string)` — custom type: data `Date`, driver `string`; writes `YYYY-MM-DD HH:MM:SS.SSS +00:00` (UTC), reads that format and ISO-ish variants found in the DB; `null` passes through.
  - `sequelizeBool(name: string)` — data `boolean`, driver `0 | 1`.
  - `jsonText<T>(name: string)` — data `T`, driver `string`; `JSON.stringify` on write; on read: string → `JSON.parse`, number/boolean (numeric affinity) → returned as is, `null` → `null`.
  - `uuid(name: string)` — `text(name)`.
- Produces: `type Db = BunSQLiteDatabase<typeof schema>`; `createDb(sqlite: Database): Db` (`server/src/db/index.ts`); `schema` re-exported from `server/src/db/schema/index.ts` with table exports named after the legacy table names (e.g. `libraries`, `libraryFolders`, `mediaProgresses`).
- Polymorphic `mediaItemId`/`mediaItemType` columns are plain columns; no Drizzle relation.

- [ ] **Step 1: Generate a starting point** with `bunx drizzle-kit pull` against the 2.38 fixture (needs `@libsql/client` dev dep), into a scratch folder. Never commit the generated file as is.
- [ ] **Step 2: Write failing tests** `types.test.ts`:
  - `sequelizeDate` round-trip: write `new Date('2026-12-07T10:11:53.046Z')` → stored text `'2026-12-07 10:11:53.046 +00:00'`; read it back → same epoch ms.
  - `jsonText` reads `'{"a":1}'` → `{a:1}`, reads `123` (integer stored) → `123`, reads `NULL` → `null`.
  - `sequelizeBool` writes `true` → `1`, reads `0` → `false`.
- [ ] **Step 3: Write failing test** `schema-coverage.test.ts`: for every table in the 2.38 fixture (`sqlite_master`), the Drizzle table exists and its column-name set equals `pragma_table_info` names. Also asserts each column whose declared type is `UUID`/`JSON`/`DATETIME`/`TINYINT(1)` uses the matching custom type (inspect `getTableConfig(table).columns[i].columnType`).
- [ ] **Step 4: Run** `bun test test/db` → FAIL.
- [ ] **Step 5: Implement** `types.ts` and the 26 schema files, hand-correcting the pulled output: types per the rules above, `primaryKey`, `notNull`, defaults, FKs with the same `onDelete`/`onUpdate` as the fixture DDL. Indexes are declared for documentation, but since the DB is never pushed, NOCASE indexes get a comment `// COLLATE NOCASE in DB`.
- [ ] **Step 6: Run** → PASS. `bunx tsc --noEmit -p server` → clean.
- [ ] **Step 7: Commit** `feat(server): drizzle schema with sequelize-compatible types`

### Task 5: Contract fixtures built by driving legacy

**Files:**
- Create: `contract/package.json` (`name: @abs/contract`), `contract/fixtures/build.ts`, `contract/fixtures/media/**` (generated, committed, < 5 MB total), `contract/fixtures/data/config/absdatabase.sqlite`, `contract/fixtures/data/metadata/**`, `contract/fixtures/users.ts`, `contract/README.md`

**Interfaces:**
- Produces (`contract/fixtures/users.ts`): `FIXTURE_USERS: Record<'root' | 'admin' | 'user' | 'restricted' | 'guest', { username: string; password: string }>` (test-only passwords) and `FIXTURE_API_KEY_NAME = 'contract-key'`.
- Produces: fixture data dir `contract/fixtures/data/{config,metadata}` usable as `CONFIG_PATH`/`METADATA_PATH` by both servers (always copied to a temp dir before use, never used in place).

- [ ] **Step 1: Implement `build.ts`.** Steps, in order:
  1. Generate media with ffmpeg (`-f lavfi -i sine=...`, a few seconds each, ID3/MP4 tags set with `-metadata`): `books/Author One/Series A/Book 1/{01,02}.mp3`, `books/Author Two/Book Solo/book.m4b` with chapters, `books/Author Three/Ebook Only/book.epub` (minimal valid EPUB zip), `podcasts/Fixture Podcast/{ep1,ep2}.mp3`.
  2. Start legacy (`legacy/dist-server/index.js`) on a temp config/metadata with `SKIP_BINARIES_CHECK=1` and `FFPROBE_PATH`/`FFMPEG_PATH` set.
  3. Via HTTP: `POST /init` (root), log in, create users `admin` (type admin), `user` (accessAllLibraries true), `restricted` (accessAllLibraries false, librariesAccessible = [book library id]), `guest`; create a book library and a podcast library on the fixture media; scan both and wait for scans to finish; create an API key; create a collection, a playlist, media progress for `user`, a share link, an RSS feed for the book.
  4. Stop legacy cleanly, then copy the DB (with `sqlite3 .backup`) and metadata into `contract/fixtures/data/`.
- [ ] **Step 2: Run** `bun contract/fixtures/build.ts` → exits 0; prints counts (users 5, libraries 2, items ≥ 4).
- [ ] **Step 3: Verify** `sqlite3 contract/fixtures/data/config/absdatabase.sqlite "pragma integrity_check; select version from migrationsMeta where key='version'"` → `ok` and `2.38.0`.
- [ ] **Step 4: Commit** fixtures + builder `test(contract): fixture data built from legacy`

### Task 6: Contract harness and comparator

**Files:**
- Create: `contract/src/types.ts`, `contract/src/compare.ts`, `contract/src/servers.ts`, `contract/src/run.ts`, `contract/cases/index.ts`, `contract/test/compare.test.ts`

**Interfaces:**
- Produces (`types.ts`):
  - `type Actor = 'root' | 'admin' | 'user' | 'restricted' | 'guest' | 'apikey' | 'anon'`
  - `interface ContractCase { name: string; method: 'GET'|'POST'|'PATCH'|'PUT'|'DELETE'; path: string /* without base path */; as: Actor; body?: unknown; headers?: Record<string,string>; allow?: string[] /* JSON pointer paths allowed to differ, each with a reason comment */; mutates?: boolean; dbTables?: string[] /* compared after a mutating case */ }`
  - `interface Captured { status: number; headers: Record<string,string>; body: Uint8Array }`
  - `interface Diff { kind: 'status'|'header'|'body'|'db'; path?: string; legacy: unknown; next: unknown }`
- Produces: `compareResponses(a: Captured, b: Captured, c: ContractCase): Diff[]` — status must match; headers compared: `content-type`, `content-security-policy`, `referrer-policy`, `cache-control`, `set-cookie` names/flags (not values), presence of `etag`; body byte-exact, unless the content type is JSON and `allow` is set: parse both, remove allowed pointers, compare canonical key order **as returned** (order-sensitive deep compare).
- Produces: `startServers(opts: { area?: string }): Promise<{ legacy: ServerHandle; next: ServerHandle; stop(): Promise<void> }>` — each server gets its own temp copy of the fixture data; legacy via `node legacy/dist-server/index.js`, next via `bun server/src/index.ts`; waits for `/healthcheck`.
- Produces: `bun contract/src/run.ts [--case <substr>]` — logs in each actor on each server (tokens are per-server), runs cases (mutating cases each get fresh server data copies), prints diffs, exits 1 on any diff.

- [ ] **Step 1: Write failing tests** `contract/test/compare.test.ts`: identical JSON → `[]`; same keys different order → one `body` diff; differing value at an allowed pointer → `[]`; `500` vs `200` → `status` diff; JSON `charset` missing on one side → `header` diff.
- [ ] **Step 2: Run** `cd contract && bun test` → FAIL.
- [ ] **Step 3: Implement** `compare.ts`, `servers.ts`, `run.ts`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `test(contract): legacy-vs-next harness`

### Task 7: HTTP app skeleton, header parity, base path, health/status

**Files:**
- Create: `server/src/app.ts`, `server/src/index.ts`, `server/src/composition.ts`, `server/src/http/base-path.ts`, `server/src/http/parity-headers.ts`, `server/src/http/json.ts`, `server/src/services/settings.ts`, `server/src/routes/system.ts`, `server/test/http/app.test.ts`, `contract/cases/system.ts`

**Interfaces:**
- Consumes: `AppConfig`, `openSqlite`, `assertSchemaVersion`, `applyBaselineIfEmpty`, `stampVersion`, `createDb`, `Db`
- Produces: `interface AppDeps { config: AppConfig; db: Db; sqlite: Database; settings: SettingsService }` (Task 8 adds `tokens: TokenService`; later services are added the same way)
- Produces: `createApp(deps: AppDeps): Hono<AppEnv>` (`app.ts`), `type AppEnv = { Variables: { user?: UserRow; deps: AppDeps } }`
- Produces: `buildDeps(config: AppConfig): Promise<AppDeps>` (`composition.ts`): open, gate (or apply baseline), stamp, create services.
- Produces: `class SettingsService { serverSettings: ServerSettings; hasRootUser(): Promise<boolean>; load(): Promise<void>; save(): Promise<void> }` reading/writing the `settings` row `server-settings` (shape from legacy `objects/settings/ServerSettings.js`, typed).
- Produces: `json(c, body, status?)` helper sending `application/json; charset=utf-8` with the same serialization as Express `res.json` (`JSON.stringify` with no spacing).
- `index.ts`: `loadConfig(process.env)` → `buildDeps` → `Bun.serve({ port, hostname, fetch: app.fetch })`; logs the base path like legacy.

- [ ] **Step 1: Write failing tests** `app.test.ts` (in-process via `app.request`):
  - `GET /audiobookshelf/ping` → 200 `{"success":true}`, `content-type: application/json; charset=utf-8`, `referrer-policy: no-referrer`, CSP `frame-ancestors 'self'`.
  - `GET /ping` (no prefix) → same response (base path rewrite).
  - `GET /audiobookshelf/healthcheck` → 200 body `OK` (Express `sendStatus`).
  - `GET /audiobookshelf/status` on a fresh DB → `isInit:false` and includes `ConfigPath`/`MetadataPath`; on the fixture → `isInit:true`, no paths, `serverVersion:"2.39.0"`.
  - A second request with `If-None-Match` set to the first response's ETag → 304.
- [ ] **Step 2: Write contract cases** `contract/cases/system.ts`: `/ping`, `/healthcheck`, `/status` as `anon`, with `allow: ['/serverVersion']` ("2.38.0 vs 2.39.0 by design").
- [ ] **Step 3: Run** unit tests → FAIL; implement; unit tests → PASS.
- [ ] **Step 4: Run** `bun contract/src/run.ts --case system` → no diffs.
- [ ] **Step 5: Commit** `feat(server): hono app with legacy header parity and system routes`

### Task 8: Auth — tokens, local login, refresh, logout, init, auth middleware

**Files:**
- Create: `server/src/services/tokens.ts`, `server/src/services/users.ts`, `server/src/auth/password.ts`, `server/src/auth/middleware.ts`, `server/src/auth/rate-limit.ts`, `server/src/routes/auth.ts`, `server/src/serializers/user.ts`, `server/test/auth/*.test.ts`, `contract/cases/auth.ts`

**Interfaces:**
- Consumes: `AppDeps`, `SettingsService`, schema `users`, `sessions`, `apiKeys`
- Produces: `class TokenService { init(): Promise<void> /* secret from JWT_SECRET_KEY or settings.tokenSecret, generated + saved if missing, like legacy initTokenSecret */; verifyAccessToken(token: string): Promise<UserRow | null> /* includes the api-key branch and the oldUserId fallback */; generateAccessToken(user: UserRow): Promise<string>; createSessionTokens(user, req): Promise<{ accessToken: string; refreshToken: string }>; rotateRefreshToken(refreshToken: string, req): Promise<{ accessToken: string; refreshToken: string; user: UserRow } | null>; invalidateUserSessions(userId: string): Promise<void> }`
- Produces: `verifyPassword(password: string, hash: string | null): Promise<boolean>` — `Bun.password.verify` for bcrypt hashes (legacy uses bcryptjs cost 8; confirm against a fixture user hash in a test; fall back to `bcryptjs` if Bun rejects the `$2a$` prefix); empty password + null hash behaves like legacy `LocalAuthStrategy`.
- Produces: `authMiddleware: MiddlewareHandler<AppEnv>` — token from `Authorization: Bearer` or `?token=`, sets `c.var.user`, 401 `Unauthorized` text body like passport.
- Produces: `userLoginResponse(user, deps): Promise<unknown>` (`serializers/user.ts`) — exact shape of legacy `Auth.getUserLoginResponsePayload`.
- Routes: `POST /login` (rate-limited like legacy `authRateLimiter`, same window/limit and response), `POST /auth/refresh` (cookie `refresh_token` or header `x-refresh-token`; sets cookie with legacy flags), `POST /logout`, `POST /init`.

- [ ] **Step 1: Write failing tests**:
  - JWT signed by jose with the fixture secret is accepted by legacy (contract), and a legacy-issued token is accepted by `verifyAccessToken` (unit, using a token minted by legacy `jsonwebtoken` in a fixture file).
  - `?token=` and Bearer give the same user; `type:'refresh'` token used as access → null; expired access token → null; inactive user → null; API key token → user; expired API key → null **and** key marked inactive like legacy.
  - `verifyPassword` with the fixture `user` hash and its password → true; wrong → false.
- [ ] **Step 2: Write contract cases** `contract/cases/auth.ts`: login success per actor (`allow` on token values and `lastSeen`-like timestamps, each with a reason), wrong password (status + body), missing body, refresh via cookie, refresh via `x-refresh-token`, refresh with a revoked token, logout, `/init` when already initialised → 500, rate limit hit after N attempts (same N as legacy).
- [ ] **Step 3: Run** → FAIL; implement; unit → PASS; `bun contract/src/run.ts --case auth` → no diffs.
- [ ] **Step 4: Commit** `feat(server): jwt auth, local login, refresh, logout, init`

### Task 9: First API area — libraries (read), serializers, porting guide

**Files:**
- Create: `server/src/routes/api/index.ts`, `server/src/routes/api/libraries.ts`, `server/src/services/libraries.ts`, `server/src/serializers/library.ts`, `server/src/http/permissions.ts`, `server/test/serializers/library.test.ts`, `contract/cases/libraries.ts`, `server/PORTING.md`

**Interfaces:**
- Consumes: `authMiddleware`, `Db`, `schema.libraries`, `schema.libraryFolders`
- Produces: `apiRouter(deps: AppDeps): Hono<AppEnv>` mounted at `${routerBasePath}/api` behind `authMiddleware` — later areas add `<area>.ts` routers to it.
- Produces: `libraryToOldJSON(lib: LibraryRow, folders: LibraryFolderRow[]): LibraryOldJSON` — same keys, same order as legacy `Library.toOldJSON` and `LibraryFolder.toOldJSON`.
- Produces: `canAccessLibrary(user: UserRow, libraryId: string): boolean` and `requireLibraryAccess` middleware matching legacy `LibraryController.middleware` (404/403 behaviour as legacy).
- Produces: `server/PORTING.md` — the recipe every later worker follows: read legacy controller + model, write contract cases first, port serializer with key order, port handler, run `bun contract/src/run.ts --case <area>`, document every `allow` entry with a reason, no new behaviour.

- [ ] **Step 1: Write contract cases** `contract/cases/libraries.ts`: `GET /api/libraries` as root/admin/user/restricted/guest/apikey/anon; `GET /api/libraries/:id` for an accessible id, an inaccessible id (restricted), an unknown id. (`include=stats` stays for Plan 2's libraries worker; mark the case `skip` with that note.)
- [ ] **Step 2: Write failing unit test** `library.test.ts`: `Object.keys(libraryToOldJSON(...))` equals the legacy key list (copied from `legacy/server/models/Library.js` `toOldJSON`), folders the same.
- [ ] **Step 3: Run** → FAIL; implement; PASS; `bun contract/src/run.ts --case libraries` → no diffs.
- [ ] **Step 4: Write `server/PORTING.md`** (≤ 80 lines) from what Tasks 7–9 actually needed.
- [ ] **Step 5: Commit** `feat(server): libraries read endpoints and porting guide`

### Task 10: CI for the branch

**Files:**
- Create: `.github/workflows/modernize-ci.yml`, `scripts/check-no-macos.sh`

- [ ] **Step 1: Write `scripts/check-no-macos.sh`**: `grep -rnE 'homebrew|\.dylib|darwin' server/src contract/src` must print nothing, and `setCustomSQLite(` may appear only in `server/src/db/sqlite.ts`; exits 1 otherwise.
- [ ] **Step 2: Write the workflow**: on `push`/`pull_request` for `feat/modernize-stack` and its sub-branches; `ubuntu-24.04`; setup Bun (pinned 1.4.x) + Node 24; install ffmpeg; download the Linux glibc `libnusqlite3` (mikiher/nunicode-sqlite v1.2, matching the runner arch) and set `NUSQLITE3_PATH`; `bun install --frozen-lockfile`; `bunx tsc --noEmit -p server`; `cd server && bun test`; `cd legacy && npm ci && npm run build:server`; `bun contract/src/run.ts`; `scripts/check-no-macos.sh`. Permissions `contents: read`.
- [ ] **Step 3: Lint** with actionlint (as in Plan 0) → clean.
- [ ] **Step 4: Push the branch and verify** `gh run list --workflow modernize-ci.yml --limit 1` → `success`. (Pushing the feature branch is allowed; nothing merges to `master`.)
- [ ] **Step 5: Commit** `ci: tests, contract suite and platform gate for the rewrite`
