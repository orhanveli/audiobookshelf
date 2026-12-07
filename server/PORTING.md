# Porting notes

## Recipe: porting one API area

Legacy (`legacy/`) is the oracle. Port behaviour, never invent it; where this file and legacy disagree, legacy wins.
Worked example: libraries read endpoints (`routes/api/libraries.ts`, `serializers/library.ts`, `http/permissions.ts`).

1. **Read legacy first.** The controller (`legacy/server/controllers/<Area>Controller.js`), the routes in `routers/ApiRouter.js` (note their order), the models' `toOldJSON`, and `User.js` permission checks.
2. **Contract cases first.** Add `contract/cases/<area>.ts`, register it in `contract/cases/index.ts`. Name every case `<area>: …`, because `--case` filters by substring of the name. One case per actor (`root admin user restricted guest apikey anon`) on every read, plus the error paths: 400 / 401 / 403 / 404, bad query values, an id the actor may not see. Take fixture ids from the fixture DB (see `cases/libraries.ts`), never hard-code. Cases for routes that are not ported yet go in `contract/cases/pending/<area>.ts`, unregistered. When your area's routes exist, register its pending file. To run a pending case before that, import it into `cases/index.ts` locally and do not commit the import.
3. **Serializer with legacy key order.** `Object.keys` order is compared by the harness. Copy the key list from legacy `toOldJSON` into a unit test (`test/serializers/<model>.test.ts`) and see it fail before writing the serializer. Dates are epoch ms (`.valueOf()`), `|| null` where legacy has it.
4. **Service + route.** Queries live in `services/<area>.ts` (Drizzle, no SQL in routes); add the service to `AppDeps` and `buildDeps`. Routes go in `routes/api/<area>.ts` and are mounted in `routes/api/index.ts` in legacy's `ApiRouter` registration order: that order decides the `Allow` header of an automatic `OPTIONS`. Do not re-add auth: `createApp` runs `authMiddleware` on `<base>/api/*` before routing.
5. **Write the response exactly as Express does.**
   - JSON: `json(c, body)` (`http/json.ts`). `res.sendStatus(n)`: `sendStatus`. `res.status(n).send('text')`: `c.body(text, n, { 'content-type': 'text/html; charset=utf-8' })`. Passport-style bare status: `endStatus`.
   - The ETag, parity headers, CORS, base path and Express 404 page come from middleware; don't set them in a handler.
   - Permission checks run in legacy's order (library 403 before lookup 404): `canAccessLibrary` / `requireLibraryAccess` in `http/permissions.ts`.
6. **Writes.** Every write transaction uses bun:sqlite `.immediate()`, as legacy's Sequelize transactions are IMMEDIATE (R10). Dates written as Sequelize strings, booleans as 0/1 (`db/types.ts`). No schema changes.
7. **Run the parity suite.** `bun contract/src/run.ts --case <area>`, then the full `bun contract/src/run.ts` and `cd server && bun test`. Local macOS needs `FFMPEG_PATH`, `FFPROBE_PATH`, `NUSQLITE3_PATH` and `SQLITE_CUSTOM_LIB_PATH` in the environment (never in committed code).
8. **Every `allow` entry gets a comment with its reason.** Allowed: values that cannot match (random ids, tokens, `serverVersion`). Not allowed: hiding a real behaviour difference. If you cannot match legacy in your scope, leave the case failing in `pending/`, add a row to the deviations table below, and say so in your report.
9. **No new behaviour.** No extra validation, fields, status codes or logging beyond what legacy does. A bug in legacy is ported as is and noted here.

Gotchas that cost time before:
- An unknown `/api/*` path is 401 for anonymous and 404 for signed-in requests (auth runs before routing).
- Hono `c.req.query(k)` returns the first of a repeated key; Express returns an array. Use `c.req.queries(k)` where legacy would see the array. That still misses what Express's `qs` parser builds from `k[]=`, `k[0]=` (arrays) and `k[a]=` (objects): Hono sees those as differently named keys.
- Legacy middleware registered as `router.get(regex, …)` (ApiCacheManager on `/^\/libraries/`) is a route, so it adds `GET,HEAD` to the `Allow` of every path it matches and makes OPTIONS answer 200 there. Read `ApiRouter.js` top to bottom for such lines.
- Express routes ignore path case (`/api/Libraries` works in legacy); Hono's do not. Deviation below; don't port it per route.
- `connect.sid` is the only cookie the harness ignores; anything else that differs is a diff.

## Deliberate deviations

Each entry: what legacy does, what this server does, why. Anything not listed here is meant to match legacy exactly; a contract diff that is not covered here is a bug.

### Auth (Task 8)

| Area | Legacy | Here | Why |
| --- | --- | --- | --- |
| Credentials in the query string on `POST /login` (R19b) | passport-local falls back to `req.query.password` when the body has none. It never read a username from the query: `legacy/server/libs/passportLocal/strategy.js:84` calls `lookup(req.query, this._usernameField)` and discards the result, so a login fully in the query string never worked. | Body only. A request with both fields in the body behaves as legacy. A missing field is the same 400 as legacy only when the query string does not carry `password` either: with the username in the body and the password in the query, legacy authenticates and this server answers 400. | Credentials in URLs end up in access logs, proxies and browser history. Restore: read `c.req.query('password')` as a fallback in `routes/auth.ts`. |
| `POST /init` without `newRoot` (R19c) | Throws inside an async handler; the request never gets a response. | 400 `Bad Request`. A non-string `username`/`password` is a 400 too. | A hung request is never wanted. |
| `connect.sid` cookie (R19a) | passport + express-session set it on `/login` and `/logout`. Never used to authenticate `/api`. | Not set. The contract harness ignores that one cookie by name (`IGNORED_COOKIES` in `contract/src/compare.ts`, see `contract/README.md`). | Spec section 5 drops express-session. |
| OIDC routes, `invalidateJwtSessionsForUser` (R19e) | Present. | Not ported. Logout clears the `openid_id_token` cookie but answers `redirect_url: null`. | Plan 2 scope. |
| `TokenService.rotateRefreshToken` return (R19d) | `null` on failure; the route then picks one of four messages. | `{ error }` carrying that message; the route answers `401 { error }` with the same four strings. It takes no request (cookies are the route's job). | Same wire behaviour, no second lookup. |
| `TokenService.createSessionTokens(user, client)` | `createTokensAndSession(user, req)` (`TokenManager.js:182`, called from `Auth.handleLoginSuccess`, `Auth.js:299`) reads the request. | Takes `ClientInfo = { ip, userAgent? }`. Callers (login route, Task 9, OIDC later) build it with `getClientIp(headers, peerAddress)` and the `user-agent` header. | Keeps Hono/Express request objects out of the service. |
| Local auth disabled | The `local` strategy is registered at startup only if `authActiveAuthMethods` includes `local`, and switched at runtime when an admin changes the setting through `MiscController` (`auth.unuseAuthStrategy` / `useAuthStrategy`, `MiscController.js:773-780`, `Auth.js:170-195`); while it is not registered `POST /login` ends in the Express 500 page. | Parity: same 500 page (`Internal Server Error`, no ETag), and a settings change applies without a restart. The gate reads `authActiveAuthMethods` on every request instead of keeping a strategy registry, so the only difference is a settings change that bypasses that controller, which here also takes effect at once. | Never let passwords work when the admin turned them off; a registry-free gate cannot go stale. |
| `isOldToken` | Set on the cached user object, so a stale flag can leak between requests. | Computed per request from the token. | Correctness. |
| Password hashing | bcryptjs, cost 8, truncates to 72 bytes. | `Bun.password` bcrypt, cost 8, fed the first 72 bytes of bcryptjs's own UTF-8 encoding (an unpaired surrogate is 3 bytes of the code unit, not U+FFFD; tested against bcryptjs-made hashes). | Bun pre-hashes longer input with SHA-512, which locks out migrated users with long passwords and makes new hashes unreadable by legacy after a rollback. |
| Body parsing | `qs`-style nested urlencoded fields; 10 MB JSON / 5 MB urlencoded limits (413); urlencoded `parameterLimit` 1000, more fields give a 413 `too many parameters` (`body-parser/lib/types/urlencoded.js:133-152`); body parsers skip `/internal-api` (`Server.js:340-341`). | Same size limits, judged from `Content-Length` before reading (a chunked body is measured after buffering). urlencoded is flat, with no `parameterLimit` (any field count is parsed). Every route is parsed, none is excluded. | Nothing in auth reads nested fields, depends on the field count, or lives under `/internal-api` (not ported). Add `qs` parsing, the field limit and the exclusion when a route needs them. |
| Failed-login log | `[LocalAuth] Failed login attempt for username "<u>" ...` with the raw username. | Same line; control characters in the username are replaced by spaces. | A client-controlled name must not forge log lines. |
| Rate limiter | `express-rate-limit`, in memory, one global bucket. | Same, per process. | Parity. Several server processes each get their own bucket. |
| Unknown-user timing | No bcrypt for an unknown or inactive user, so timing reveals which usernames exist. | Same. | Parity. Hardening (verify against a dummy hash) is an owner decision. |
| Session `ipAddress` | Dual-stack peers appear as `::ffff:127.0.0.1`. | Bun's peer address (`127.0.0.1`). | Metadata only, not compared. |
| `mediaProgress` order in the login payload | Legacy join order. | Database order. | Not observable in the fixture (no progress rows); revisit when Task 9+ cases cover it. |

### Libraries (Task 9)

| Area | Legacy | Here | Why |
| --- | --- | --- | --- |
| `?include=stats` on `GET /libraries`, `?include=filterdata` on `GET /libraries/:id` | Adds `stats` per library / answers `{ filterdata, issues, numUserPlaylists, library }`. | Ignored: the plain payload. Cases are in `contract/cases/pending/libraries.ts`. | Needs the library-item filter queries; Plan 2's libraries worker. |
| `OPTIONS /api/libraries[/:id]` for a signed-in user | `Allow: GET,HEAD,POST` and `GET,HEAD,PATCH,DELETE` (the write routes exist). | `GET,HEAD`, derived from the routes registered. | Matches when the write routes are ported (pending cases). Anonymous `OPTIONS` is 401 in both and is registered. |
| `?limit=` / `?page=` on `/libraries/:id` | `req.query` is overwritten with the coerced number for later handlers. | Validated the same way, `c.req.query` left as sent. | Nothing reads it yet; the sub-resource handlers in Plan 2 must coerce again. |
| `GET /libraries` folder order | Folders of each library come back sorted by folder id: a query-planner effect of the join (automatic index on `libraryId, id`), not a declared ORDER BY. `GET /libraries/:id` has no such index and returns rowid order. Observed with legacy's SQLite 3.44.2 on a small DB; a DB with `sqlite_stat1` might plan differently. | Same: the list orders folders by id, the single library keeps rowid order. | Observable with two or more folders (UUIDs rarely sort in insertion order). Pinned in `test/http/libraries.test.ts`. |
| `limit[]=` / `limit[0]=` on `/libraries/:id` | `qs` makes a one-element array, `Number(['-1'])` is -1: 400. | Not read: 200. | Needs a qs-style query parser. Pending case `limit[] array form`. |
| Response cache | `router.get(/^\/libraries/, apiCacheManager.middleware)` caches GET responses under `/api/libraries*` and, being a route, makes `OPTIONS /api/libraries/<anything>` answer 200 `Allow: GET,HEAD`. | No cache; those OPTIONS are the 404 page (unknown sub-path). | The cache is invisible except for staleness. The OPTIONS side is a pending case; it closes when the sub-resources exist, if the `GET,HEAD` route is added then. |
| Path case (R22) | Express routing is case-insensitive: `GET /api/Libraries` is 200 (verified against legacy). | Exact match: 404. | Lowercasing paths risks corrupting case-sensitive ids and params; no known client sends mixed-case paths. Pending case `mixed-case path`. |
