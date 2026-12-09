# Spike report: Bun + Hono + Drizzle (bun:sqlite) + Socket.IO bun-engine

**Verdict: GO WITH CHANGES.** All 6 checks pass. The libraries endpoint returned a byte-identical body and the socket `auth` → `init` protocol behaves the same. The changes needed are known and bounded: the Drizzle schema has to be hand-fixed after introspection, a few Express default headers must be re-added, and the SQLite library needs per-platform loading.

Environment: Bun 1.4.4, macOS, hono 4.13.23, drizzle-orm 0.45.4, drizzle-kit 0.31.11, socket.io 4.8.4, @socket.io/bun-engine 0.1.2, jose 6.3.0, TypeScript 7.0.2 (strict). The old server is the main checkout's `dist-server/index.js` at the same commit (5ae4109b). It ran on port 3333 against its own DB copy (`data/node-config/`). The spike ran on port 3334 against `data/spike.sqlite`. The real DB was not touched. Nothing was committed and nothing outside `spike/` was modified.

| # | Check | Result |
|---|-------|--------|
| 1 | drizzle-kit pull | **PARTIAL**: all tables come out, but the types need manual fixes |
| 2 | bun:sqlite + libnusqlite3 | **PASS** |
| 3 | Hono + JWT, `GET /audiobookshelf/api/libraries` | **PASS**: body byte-identical; headers differ |
| 4 | Socket.IO via bun-engine, `auth` → `init` | **PASS** |
| 5 | Range streaming with `Bun.file` | **PASS** |
| 6 | Node-isms under Bun | **PASS** |

## 1. Drizzle introspection: PARTIAL
- Command: `bunx drizzle-kit pull` (`drizzle.config.ts`, dialect sqlite).
- First run failed with `Please install either 'better-sqlite3' or '@libsql/client'`. drizzle-kit does not use `bun:sqlite`, so I added `@libsql/client` as a dev dependency.
- Second run: `26 tables, 306 columns, 48 indexes, 27 foreign keys fetched`. It wrote `drizzle/schema.ts` (430 lines), `relations.ts` and `0000_*.sql` (the SQL is fully commented out, which is correct for an existing DB).
- What it got wrong. Sequelize declares SQLite columns with type names that SQLite maps to the NUMERIC storage class, so:
  - `UUID`, `JSON` and `DATETIME` all became `numeric()`: 145 columns. Values come back as plain strings, so every JSON column needs `JSON.parse` and every date needs parsing.
    - Fix: hand-edit to `text()` for UUIDs, `text({mode:'json'}).$type<T>()` for JSON, and a `customType` for dates. Sequelize stores dates as `'2026-12-07 10:11:53.046 +00:00'` strings. Drizzle's `integer({mode:'timestamp'})` would break compatibility with existing rows.
  - `TINYINT(1)` became `integer()`, not `{mode:'boolean'}`.
  - `COLLATE NOCASE` was dropped on 7 indexes (`books_title`, `series_name`, `authors_name`, and 4 `library_items_*` indexes). Index count matches (27 = 27 in `sqlite_master`), but generated migrations would rebuild these indexes without NOCASE.
  - Polymorphic links (`mediaItemId` + `mediaItemType` pointing at book or podcastEpisode) have no FK, so `relations.ts` has no relation for them. They need hand-written relations or queries.
  - The generated schema does not type-check under `verbatimModuleSyntax`: `TS1484 'AnySQLiteColumn' is a type and must be imported using a type-only import`. I patched the import line by hand.
- The FKs (cascade and set null) and unique indexes came through correctly.
- **Action:** treat the pulled schema as a starting point and hand-maintain it. Never run `drizzle-kit push` or `generate` diffs against existing DBs without review. The Umzug `migrationsMeta` table must stay as the migration source of truth during the transition.

## 2. bun:sqlite + nusqlite3: PASS
- `src/db.ts` calls `Database.setCustomSQLite('/opt/homebrew/opt/sqlite/lib/libsqlite3.dylib')`, then `new Database()`, then `loadExtension(NUSQLITE3_PATH)`. Drizzle wraps the same client.
- Without `setCustomSQLite`, it fails with `This build of sqlite3 does not support dynamic extension loading` (macOS system SQLite).
- `bun src/check2.ts` output:
  - `sqlite_version 3.54.1`
  - `unaccent('Öğretmen Duyşen çağ éàü')` returns `Ogretmen Duysen cag eau`
  - `lower('ÖĞRETMEN İSTANBUL ÇAĞ')` returns `öğretmen i̇stanbul çağ`
  - `upper()` is Unicode-aware too
- These are the functions the existing code uses: `unaccent()` in `Database.js:971` and Unicode `lower()` in `uploadPath.js` and `Series.js`.
- Gotcha: `setCustomSQLite` is process-global and must run before the first `Database` is opened. It is macOS-only; Linux Bun uses system SQLite, which allows extensions. The Docker and Windows paths are untested.

## 3. Hono + JWT + libraries: PASS
- Token secret: `JWT_SECRET_KEY` env, falling back to `settings['server-settings'].tokenSecret`, the same as `TokenManager.initTokenSecret`.
- Verification: jsonwebtoken's `verify(..., {ignoreExpiration:true})` is mirrored with jose `jwtVerify(token, key, {algorithms:['HS256','HS384','HS512'], currentDate:new Date(0)})`, followed by the same manual checks as the current server: `type!=='refresh'`, `exp`, user lookup by `id` or `extraData.oldUserId`, and `isActive`. The token is read from the Bearer header or `?token=`, like passport-jwt.
- Token: signed with the DB secret for user `root`, with `{userId, username, jti, type:'access', exp}`. This is the same shape as `generateTempAccessToken`.
- `curl` on both ports, then `cmp data/old.raw data/new.raw` printed `BYTE-IDENTICAL (922 bytes)`. The `?token=` variant is also identical.
- No token, a bad token, and an expired token all return `401 Unauthorized` on both servers.
- **Header diff** (the body matches, the headers don't): old Express sends `content-security-policy: frame-ancestors 'self'`, `referrer-policy: no-referrer`, `Content-Type: application/json; charset=utf-8`, a weak `ETag`, and `Keep-Alive`. Hono sends `application/json` with no charset, no ETag and no security headers. Fix with Hono `secureHeaders()`, `etag()`, and a charset in the content type.
- Not covered:
  - The API-key token branch (`type:'api'`, which deactivates expired keys) is stubbed.
  - Only one user exists (root), so the `librariesAccessible` filter for non-admin users is implemented but was not exercised.
  - Express key order: `toOldJSON` field order was reproduced by hand. A real port needs serializers per model.

## 4. Socket.IO on bun-engine: PASS
- There are two engines and two `io` servers, mirroring `SocketAuthority`: `/socket.io/` (legacy) and `/audiobookshelf/socket.io/`. Both are mounted in Hono with `app.all(path, c => engine.handleRequest(c.req.raw, c.env))`.
- The engines share one Bun `websocket` handler. That works because bun-engine dispatches through `ws.data.transport`. I used `idleTimeout` from `engine.handler()` (50s); Bun's default would drop connections during the ping interval.
- `bun src/socket-client.ts` was run for {3333, 3334} × {both paths} × {websocket, polling}. All 8 connections received `init {"userId":"2931…","username":"root","usersOnline":[…]}`, and a bad token got `auth_failed {"message":"Invalid token"}` on both servers. With the client's default transports, the connection upgraded to `websocket`.
- The `usersOnline` contents differ: the spike stubs `[]`, while the old server returns real presence. That is app logic, not transport.
- **socketio/socket.io#5394** (headers missing in the handshake): this is CLOSED, fixed in bun-engine 0.0.3, and we run 0.1.2. The spike logged `socket.handshake.headers` (4–6 keys) and `handshake.url`, so both are populated. It does not affect ABS anyway: auth goes through the `auth` event payload, not headers or `allowRequest`.
- Not covered: `cors` options were passed to bun-engine but not tested cross-origin. The `user_online`/`user_offline` admin broadcasts, `lastSeen` updates, and the remaining event handlers were not ported.

## 5. Range streaming: PASS
- `GET /audiobookshelf/spike/audio` uses `Bun.file(path).slice(start, end+1)` and builds the 206 response by hand. The test file is a 527 MB mp3.

| Request | Response |
|---|---|
| no Range | `200`, `Accept-Ranges: bytes`, full length |
| `bytes=0-99` | `206`, `Content-Range: bytes 0-99/527118552`, 100 bytes |
| `bytes=1000-` | `206`, `bytes 1000-527118551/527118552` |
| `bytes=-500` | `206`, `bytes 527118052-527118551/527118552`, 500 bytes |
| `bytes=999999999-` | `416`, `Content-Range: bytes */527118552` |

- `cmp` of a `bytes=1000-1999` response against `dd` of the file: the bytes match. Content-Type is inferred as `audio/mpeg`.
- Not handled: multi-range, `If-Range`, and `Last-Modified`/ETag. Express `send` does conditional GET; a production helper would need to add it.

## 6. Node-isms: PASS
- Script: `bun src/check6.ts`.
  - `nodemailer` 10.6.4: `jsonTransport` `sendMail` with an attachment works and returns a messageId. SMTP over a real socket was not tested.
  - `openid-client` 6.9.1: `Configuration`, PKCE helpers and `buildAuthorizationUrl` work. Discovery and token exchange against a real IdP were not tested.
  - `xml2js`: `parseStringPromise` and `Builder` work.
  - `htmlparser2` 12: `parseDocument` and `DomUtils` work, including UTF-8 text.
  - `node-unrar-js` 2.0.2: the WASM module loads. I used the upstream test fixtures because no RAR tool is available locally. `FolderTest.rar` extracted `long.txt` (1,049,076 bytes) and the `中文` entries with correct sizes.
  - ffprobe through `Bun.spawn`: exit 0, JSON `duration=21959.34s format=mp3`. Through `node:child_process.execFile`: printed `ffprobe version 5.1-tessus`.
- Versions are latest-from-npm, not the repo's pinned versions. Check the existing call sites against openid-client v6 and nodemailer 10.

## Surprises and gotchas
1. drizzle-kit needs `@libsql/client` or `better-sqlite3` even on Bun, as a dev dependency only. Runtime stays on `bun:sqlite`.
2. Sequelize type names (`UUID`, `JSON`, `DATETIME`) all become NUMERIC through introspection, so the schema must be hand-curated. Date strings must keep the Sequelize format when written, or older rows and newer rows end up in mixed formats.
3. `COLLATE NOCASE` is lost on index introspection. Any sort or search that relies on it needs an explicit `sql` collate.
4. `setCustomSQLite` is macOS-only and process-global; the packaging story (pkg, Windows) needs its own spike.
5. Express adds CSP, referrer-policy, ETag and charset implicitly. Byte-compatible bodies are easy, but header parity takes deliberate middleware.
6. bun-engine is young (0.1.x). Two paths work with one shared websocket handler, but no Node `IncomingMessage` reaches the handlers: anything in SocketAuthority that reads `socket.request` must be rewritten.
7. `bun init` scaffolds `CLAUDE.md`/`README.md`. Delete them only by absolute path, because the macOS filesystem is case-insensitive.

## Recommendation: GO WITH CHANGES
The stack works for the hard parts: extension loading, JWT parity, socket protocol on both paths and both transports, Range streaming, and the risky dependencies. Before committing to it:
- **Schema:** hand-curate the Drizzle schema with JSON, date, boolean and UUID custom types, NOCASE handling and polymorphic relations. Add a golden-file test that compares the Sequelize and Drizzle JSON output for each model's `toOldJSON`/`toJSON`, run against a fixture DB.
- **Response parity:** add a header-parity middleware (secureHeaders, etag, charset) and a contract test that diffs old and new responses per endpoint. The `cmp` approach used here scales.
- **Platform spikes:** test Linux/Docker extension loading and Windows packaging separately; `pkg` is not available under Bun, so evaluate `bun build --compile`.
- **Migrations:** keep Umzug/`migrationsMeta` as the migration authority until the Sequelize models are retired.

Files: `src/server.ts`, `src/db.ts`, `src/sign.ts`, `src/socket-client.ts`, `src/check2.ts`, `src/check6.ts`, `drizzle/`, `drizzle.config.ts`. Logs and DB copies are in `data/`, which is gitignored.

## Linux / Docker

**Updated verdict: GO WITH CHANGES.** All runtime checks pass on Alpine/musl for both linux/arm64 (native) and linux/amd64 (QEMU). No macOS-specific code remains in the app path. The open items are still the ones from part 1: hand-fixing the Drizzle schema and matching Express's response headers. Docker added no new blockers.

**Setup**
- Base image: `oven/bun:1.4.5-alpine@sha256:da816670775f4c2b4e990b6b1847cf5540dcdc721a42033dd331ce7a88ba6a3b` (latest 1.4.x Alpine tag on Docker Hub; covers amd64 and arm64). Inside the container: Alpine 3.24.4, Bun 1.4.5.
- Docker: OrbStack, Docker 29.8.2 on an arm64 host.
- `src/db.ts` now calls `Database.setCustomSQLite(SQLITE_CUSTOM_LIB_PATH)` only when that env var is set. The extension path comes only from `NUSQLITE3_PATH`. `grep -rn "homebrew\|dylib\|darwin" src` finds nothing. db.ts logs `[db] setCustomSQLite NOT called` in both containers.
- On macOS, running without the env var fails as expected, because the system SQLite cannot load extensions. With `SQLITE_CUSTOM_LIB_PATH` set it still works. `tsc --noEmit` passes.
- `spike/Dockerfile` has 3 stages:
  1. nusqlite3: downloads `libnusqlite3-linux-musl-{x64,arm64}.zip` from mikiher/nunicode-sqlite v1.2 by `TARGETPLATFORM`, exactly as the repo Dockerfile does, into `/usr/local/lib/nusqlite3/`.
  2. deps: `bun install --production --frozen-lockfile --omit=peer`.
  3. runtime: `apk add ffmpeg`, `USER bun`, `CMD bun src/server.ts`.
- The runtime image also copies `drizzle/schema.ts` and `relations.ts`, because the server imports them. The brief's list of files to copy left these out.
- Test harness: `spike/run-docker-checks.sh <arch> <port>`. Each arch got a fresh copy of the DB, mounted read-write at `/data`, and the mp3 mounted read-only. Logs are in `data/docker-{arm64,amd64}/checks.log`.

| Check | linux/arm64 (native) | linux/amd64 (QEMU) |
|---|---|---|
| 2. bun:sqlite + nusqlite3 | **PASS**: `sqlite_version 3.54.1`; `unaccent` gives `Ogretmen Duysen cag eau`; `lower`/`upper` handle Unicode; setCustomSQLite not called | **PASS**: identical output |
| 3. `GET /audiobookshelf/api/libraries` | **PASS**: `cmp` against `data/old.raw` is BYTE-IDENTICAL (922 bytes); the `?token=` variant is identical; no token or bad token returns 401 | **PASS**: identical results |
| 4. Socket.IO (run from host) | **PASS**: both paths × websocket/polling, `auth` gets `init` back; a bad token gets `auth_failed {"message":"Invalid token"}` | **PASS**: identical results |
| 5. Range streaming | **PASS**: no Range gives 200 with the full 527118552 bytes; `0-99` gives 206 `bytes 0-99/527118552`; `-500` gives 206 `bytes 527118052-527118551/…`; an out-of-range request gives 416 `bytes */527118552`; the slice matches `dd` of the file | **PASS**: identical results |
| 6. Node-isms | **PASS**: nodemailer, openid-client v6, xml2js, htmlparser2, node-unrar-js (WASM, extracted `long.txt` 1049076 bytes) and Alpine ffprobe 8.1.4 via `Bun.spawn` (exit 0) and `child_process` all OK | **PASS**: identical results |
| Cold start (`docker run -d` to first 200, 3 runs) | 0.18 / 0.23 / 0.20 s (0.69 s on the very first run) | 1.87 / 2.02 / 2.12 s (emulated) |
| Image size | 249 MB | 274 MB |

**amd64 emulation:** OrbStack has `rosetta: false`, so the amd64 container ran under QEMU user-mode. The default (non-baseline) x64 Bun build ran without SIGILL or illegal-instruction errors, both during `bun install` in the build and at runtime. No `-baseline-alpine` tag exists for oven/bun 1.4.x, so there was no fallback to try anyway. Note that `/proc/cpuinfo` under QEMU reports no flags, so it cannot tell us whether AVX2 is available. Real x86 hosts without AVX2 have not been tested.

**Image size breakdown (arm64):**
- Bun binary: 95 MB.
- `apk add ffmpeg` layer: 107 MB. This is the biggest item. The current Node image carries the same ffmpeg.
- node_modules: 37 MB.
- libnusqlite3.so: 0.27 MB.
- I did not build the current Node image for comparison.

**Gotchas**
1. **`bun install --production` still installs auto-resolved peer deps.** Here that pulled in typescript, `@typescript/*`, `@libsql/client` (via drizzle-orm's optional peer, because it is in the lockfile as a dev dependency) and bun-types. node_modules was 84 MB, and `--omit=peer` brought it to 37 MB. The first image was 302 MB; after the fix, 249 MB.
2. **Bun on Linux bundles its own SQLite 3.54.1 with extension loading enabled.** No custom SQLite library and no `apk add sqlite-libs` is needed. The musl nusqlite3 `.so` loads directly. `setCustomSQLite` is purely a macOS dev concern.
3. **ffprobe version drift changes output.** Alpine ships ffprobe 8.1.4; the repo's macOS binary is 5.1. The same mp3 reports duration `21959.305850` on 8.1.4 and `21959.340408` on 5.1. The Node image already uses Alpine's ffmpeg, so production is unchanged, but fixtures and tests that compare probe output must pin to one version.
4. **Bun prints `Started development server`** because `NODE_ENV` is not set to `production`. Set `NODE_ENV=production` in the image.
5. **Bind-mounted DB:** the container runs as `USER bun` (uid 1000), so the host DB directory and file had to be made writable (`chmod 777` on the dir, `666` on the file) for SQLite's journal. Production `/config` volumes will need the same ownership decision; the current image runs as root.
6. **A Docker Hub tag pin alone is mutable,** so the Dockerfile also pins by digest.

**Cleanup:** removed the containers `abs-spike-{arm64,amd64}` and `cs-{arm64,amd64}`. Removed the images `abs-spike:{arm64,amd64,verify}`, which at about 250 MB are not small, and `alpine:3`, which I pulled for the CPU probe. No spike images remain. The buildx layer cache (oven/bun base, apk layers) is still in OrbStack's builder cache; `docker builder prune` clears it. Nothing was pushed or committed, and nothing outside `spike/` was modified.
