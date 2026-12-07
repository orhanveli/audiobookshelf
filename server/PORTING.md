# Porting notes

Task 9 adds the porting recipe above this section. Until then this file only records where the server knowingly differs from `legacy/`.

## Deliberate deviations

Each entry: what legacy does, what this server does, why. Anything not listed here is meant to match legacy exactly; a contract diff that is not covered here is a bug.

### Auth (Task 8)

| Area | Legacy | Here | Why |
| --- | --- | --- | --- |
| Credentials in the query string on `POST /login` (R19b) | passport-local falls back to `req.query.password` when the body has none. It never read a username from the query: `legacy/server/libs/passportLocal/strategy.js:84` calls `lookup(req.query, this._usernameField)` and discards the result, so a login fully in the query string never worked. | Body only. A missing body field is the same 400 as legacy. | Credentials in URLs end up in access logs, proxies and browser history. Restore: read `c.req.query('password')` as a fallback in `routes/auth.ts`. |
| `POST /init` without `newRoot` (R19c) | Throws inside an async handler; the request never gets a response. | 400 `Bad Request`. A non-string `username`/`password` is a 400 too. | A hung request is never wanted. |
| `connect.sid` cookie (R19a) | passport + express-session set it on `/login` and `/logout`. Never used to authenticate `/api`. | Not set. The contract harness ignores that one cookie by name (`IGNORED_COOKIES` in `contract/src/compare.ts`, see `contract/README.md`). | Spec section 5 drops express-session. |
| OIDC routes, `invalidateJwtSessionsForUser` (R19e) | Present. | Not ported. Logout clears the `openid_id_token` cookie but answers `redirect_url: null`. | Plan 2 scope. |
| `TokenService.rotateRefreshToken` return (R19d) | `null` on failure; the route then picks one of four messages. | `{ error }` carrying that message; the route answers `401 { error }` with the same four strings. It takes no request (cookies are the route's job). | Same wire behaviour, no second lookup. |
| `TokenService.createSessionTokens(user, client)` | `(user, req, res)` reads the request. | Takes `ClientInfo = { ip, userAgent? }`. Callers (login route, Task 9, OIDC later) build it with `getClientIp(headers, peerAddress)` and the `user-agent` header. | Keeps Hono/Express request objects out of the service. |
| Local auth disabled | The `local` strategy is registered once at startup only if `authActiveAuthMethods` includes `local`; otherwise `POST /login` ends in the Express 500 page. | Same 500 page (`Internal Server Error`, no ETag), but `authActiveAuthMethods` is read on every request, so a settings change applies without a restart. | Never let passwords work when the admin turned them off. |
| `isOldToken` | Set on the cached user object, so a stale flag can leak between requests. | Computed per request from the token. | Correctness. |
| Password hashing | bcryptjs, cost 8, truncates to 72 bytes. | `Bun.password` bcrypt, cost 8, fed the first 72 UTF-8 bytes. | Bun pre-hashes longer input with SHA-512, which locks out migrated users with long passwords and makes new hashes unreadable by legacy after a rollback. |
| Body parsing | `qs`-style nested urlencoded fields; 10 MB JSON / 5 MB urlencoded limits (413). | Same limits, judged from `Content-Length` before reading (a chunked body is measured after buffering). urlencoded is flat. | Nothing in auth reads nested fields. Add `qs` parsing when a route needs it. |
| Failed-login log | `[LocalAuth] Failed login attempt for username "<u>" ...` with the raw username. | Same line; control characters in the username are replaced by spaces. | A client-controlled name must not forge log lines. |
| Rate limiter | `express-rate-limit`, in memory, one global bucket. | Same, per process. | Parity. Several server processes each get their own bucket. |
| Unknown-user timing | No bcrypt for an unknown or inactive user, so timing reveals which usernames exist. | Same. | Parity. Hardening (verify against a dummy hash) is an owner decision. |
| Session `ipAddress` | Dual-stack peers appear as `::ffff:127.0.0.1`. | Bun's peer address (`127.0.0.1`). | Metadata only, not compared. |
| `mediaProgress` order in the login payload | Legacy join order. | Database order. | Not observable in the fixture (no progress rows); revisit when Task 9+ cases cover it. |
