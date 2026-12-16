# Plan 2 · A3 Me, users, API keys, auth settings, OIDC

> Part of Plan 2. Read the index first: `docs/superpowers/plans/2026-12-08-plan-2-backend-api-areas.md` (Global Constraints, Review Focus, the Plan 3 seam, branches and merging), then the Interfaces blocks of the shared tasks in `2026-12-08-plan-2-shared.md` (S1–S7, referred to below by number). Branch `modernize/p2-users-auth`. Deviations go in `server/porting/users-auth.md` (S4 moved Plan 1's auth table there). Every task follows `server/PORTING.md` and ends with: `bun contract/src/run.ts --case <prefix>` for its prefixes (`me:`, `users:`, `api-keys:`, `auth-settings:`, `oidc:`, `auth:`) → no diffs, `cd server && bun test` → pass, `bunx tsc --noEmit -p server` and `-p contract` → clean, then its commit.

**Owns:** `server/src/routes/api/users-auth.ts`, `server/src/areas/users-auth.ts`, `server/src/services/users-auth/**`, `server/src/services/queries/user-stats.ts`, `server/src/routes/oidc.ts`, `server/src/http/oidc-cookies.ts`, `server/src/serializers/api-key.ts`, changes to Plan 1's `server/src/routes/auth.ts`, `server/src/services/tokens.ts`, `server/src/services/users.ts`, `server/src/serializers/user.ts` (after S6, which adds `userToOldJSONMinimal`), `server/src/auth/rate-limit.ts`, `server/test/users-auth/**`, `contract/cases/{me,users,api-keys,auth-settings,oidc}*.ts`, `contract/stubs/users-auth.ts` (stub identity provider, keys under `/users-auth/`), `server/porting/users-auth.md`.

**Produces for other areas** (`UsersAuthArea` and plain exports):
- `userToOldJSONForBrowser(user, progress)` in `serializers/user.ts` (legacy `User.toOldJSONForBrowser`; A3's own routes). `userToOldJSONMinimal`, which A4 uses, is S6's.
- `getUserListeningSessions(userId: string): Promise<OpenPlaybackSession[]>` (legacy's session objects, sorted by `updatedAt` descending), `getUserListeningStats(userId: string): Promise<ListeningStats>` (`ApiRouter.js:530-560`; P2-R18). Used by A8 (stats) if needed.

## Inventory

Legacy: `routers/ApiRouter.js:134-142, 174-196, 343-346, 355, 363-364`, `controllers/MeController.js`, `UserController.js`, `ApiKeyController.js`, `MiscController.authorize/getAuthSettings/updateAuthSettings`, `Auth.js:363-524`, `auth/OidcAuthStrategy.js`, `auth/TokenManager.js:467-506`.

| Route | Legacy handler | Task |
|---|---|---|
| `GET /me` | `getCurrentUser` | A3.1 |
| `GET /me/sessions` | `getSessions` | A3.1 |
| `DELETE /me/sessions/:id` | `deleteSession` | A3.2 |
| `GET /me/progress` | `getAllMediaProgress` | A3.1 |
| `GET /me/bookmarks` | `getAllBookmarks` | A3.1 |
| `GET /me/bookmarks/:libraryItemId` | `getBookmarksForLibraryItem` | A3.1 |
| `GET /me/listening-sessions` | `getListeningSessions` | A3.1 |
| `GET /me/item/listening-sessions/:libraryItemId/:episodeId?` | `getItemListeningSessions` | A3.1 |
| `GET /me/listening-stats` | `getListeningStats` | A3.1 |
| `GET /me/progress/:id/remove-from-continue-listening` | `removeItemFromContinueListening` | A3.2 |
| `GET /me/progress/:id/:episodeId?` | `getMediaProgress` | A3.1 |
| `PATCH /me/progress/batch/update` | `batchUpdateMediaProgress` | A3.2 |
| `PATCH /me/progress/:libraryItemId/:episodeId?` | `createUpdateMediaProgress` | A3.2 |
| `DELETE /me/progress/:id` | `removeMediaProgress` | A3.2 |
| `POST /me/item/:id/bookmark` | `createBookmark` | A3.2 |
| `PATCH /me/item/:id/bookmark` | `updateBookmark` | A3.2 |
| `DELETE /me/item/:id/bookmark/:time` | `removeBookmark` | A3.2 |
| `PATCH /me/password` | `updatePassword` (password-change rate limiter) | A3.2 |
| `GET /me/items-in-progress` | `getAllLibraryItemsInProgress` | A3.1 |
| `GET /me/series/:id/remove-from-continue-listening` | `removeSeriesFromContinueListening` | A3.2 |
| `GET /me/series/:id/readd-to-continue-listening` | `readdSeriesFromContinueListening` | A3.2 |
| `GET /me/stats/year/:year` | `getStatsForYear` | A3.1 |
| `POST /me/ereader-devices` | `updateUserEReaderDevices` | A3.2 |
| `POST /users` | `UserController.create` | A3.3 |
| `GET /users` | `findAll` | A3.3 |
| `GET /users/online` | `getOnlineUsers` | A4 (playback) |
| `GET /users/:id` | `findOne` | A3.3 |
| `PATCH /users/:id` | `update` | A3.3 |
| `DELETE /users/:id` | `delete` | A3.3 |
| `PATCH /users/:id/openid-unlink` | `unlinkFromOpenID` | A3.3 |
| `GET /users/:id/listening-sessions` | `getListeningSessions` | A3.3 |
| `GET /users/:id/listening-stats` | `getListeningStats` | A3.3 |
| `GET/POST /api-keys`, `PATCH/DELETE /api-keys/:id` | `ApiKeyController.*` | A3.3 |
| `POST /authorize` | `MiscController.authorize` | A3.1 |
| `GET /auth-settings` | `MiscController.getAuthSettings` | A3.4 |
| `PATCH /auth-settings` | `MiscController.updateAuthSettings` | A3.4 |
| `GET /auth/openid` | `Auth.js:363` | A3.5 |
| `GET /auth/openid/mobile-redirect` | `Auth.js:381` | A3.5 |
| `GET /auth/openid/callback` | `Auth.js:384` | A3.5 |
| `GET /auth/openid/config` | `Auth.js:464` | A3.5 |
| `POST /logout` (OIDC `redirect_url`, `allDevices`) | `Auth.js:486` (Plan 1 route) | A3.5 |

Route order inside `users-auth.ts` is legacy's: `/me/progress/batch/update` before `/me/progress/:libraryItemId`, `/me/progress/:id/remove-from-continue-listening` before `/me/progress/:id/:episodeId?` (pin both with a test).

### Task A3.1: Me reads, `/authorize`, listening stats

**Files:**
- Create: `server/src/services/users-auth/me.ts`, `server/src/services/users-auth/listening.ts`, `server/src/services/queries/user-stats.ts`, `server/test/users-auth/listening.test.ts`, `contract/cases/me-read.ts`
- Modify: `routes/api/users-auth.ts`, `areas/users-auth.ts`

**Interfaces:**
- Consumes: Plan 1 `userLoginResponse`, `oldUserJson`; S5 `findAllExpandedWhere`, `libraryItemToOldJSONMinified`; S6 `checkCanAccessLibraryItem`, `mediaProgressToOldJSON`, `playbackSessionToOldJSON`.
- Produces: the two listening helpers (top), `getStatsForYear(userId: string, year: number)` (legacy `utils/queries/userStats.js`).

- [ ] **Step 1: Contract cases** `me: …` as every actor (fixture `user` has sessions, bookmarks, progress from S2): `GET /me`, `/me/sessions` (with the `x-refresh-token` header, and as `guest`: empty list), `/me/progress`, `/me/bookmarks`, `/me/bookmarks/:libraryItemId` (own item, hidden item as `tagged` 403, unknown 404), `/me/listening-sessions?itemsPerPage=1&page=0`, `/me/item/listening-sessions/:libraryItemId/:episodeId`, `/me/listening-stats`, `/me/progress/:id` and `/:id/:episodeId` (found, 404), `/me/items-in-progress?limit=…`, `/me/stats/year/2026` and `/year/abc` (400), `POST /authorize` per actor.
- [ ] **Step 2: Unit test** `listening.test.ts`: stats totals and `days`/`dayOfWeek` buckets equal legacy's for the fixture sessions (captured JSON), in the server's time zone handling as legacy (`date-and-time` local dates; pin `TZ=UTC` in the test).
- [ ] **Step 3: Run** → FAIL. **Step 4: Implement.** **Step 5: Run** → PASS. **Step 6: Commit** `feat(server): me read endpoints, authorize, listening stats`

### Task A3.2: Me writes, password change, session invalidation

**Files:**
- Create: `server/src/services/users-auth/progress.ts`, `server/src/services/users-auth/bookmarks.ts`, `server/test/users-auth/progress.test.ts`, `server/test/users-auth/invalidate-sessions.test.ts`, `contract/cases/me-write.ts`
- Modify: `routes/api/users-auth.ts`, `server/src/services/tokens.ts`, `server/src/auth/rate-limit.ts`

**Interfaces:**
- Consumes: `ports.realtime.clientEmitter`, S4 `SettingsService.getEmailSettings` (never null: legacy's defaults when no row) / `saveEmailSettings` (A3 does not edit `services/settings.ts`; A8 owns it).
- Produces: `TokenService.invalidateJwtSessionsForUser(user: UserRow, currentUserId: string, refreshToken: string | undefined, client: ClientInfo): Promise<Tokens | null>` (legacy `TokenManager.js:467-506`: same user with a refresh token → rotate that session, delete the others, return new tokens and set the cookie in the route; otherwise delete all sessions, `null`). `createAuthRateLimiter(cfg, routerBasePath?, key?: (c: Context<AppEnv>) => string)` gains the optional `key`: with it, one fixed-window bucket per key, otherwise the one global bucket as today. `PATCH /me/password` uses its own instance with the same `rateLimitAuth` config and `key: (c) => c.get('user')?.id ?? <legacy UNKNOWN_USER_KEY>` (legacy `RateLimiterFactory.getPasswordChangeRateLimiter`, `utils/rateLimiterFactory.js:137-148`: same config as the auth limiter, keyed by `req.user?.id`). No second limiter function.

- [ ] **Step 1: Contract cases** (`mutates`, `dbTables: ['mediaProgresses']` / `['users']` / `['sessions']`, `pairGroup`s): create, update and finish progress on a book and on an episode; `batch/update` with two entries and with an empty array (400); `DELETE /me/progress/:id` (own, someone else's 404); `remove-from-continue-listening` for an item and a series, `readd`; bookmarks create/update/delete (time not found 404, hidden item 403); `PATCH /me/password` (wrong current password: legacy's status and body; `guest` 403; success rotates the refresh cookie: compare `set-cookie` flags), the limiter after N attempts (`repeat`); `DELETE /me/sessions/:id` (non-UUID 400, not owned 404, `guest` 403); `POST /me/ereader-devices` (`dbTables: ['settings']`, user without `createEreader` 403).
- [ ] **Step 2: Unit tests**: recording ports see `user_updated` to the user after each progress/bookmark write, none when `batch/update` changes nothing; `invalidateJwtSessionsForUser` both branches; `createAuthRateLimiter` with `key`: two keys get separate buckets (key A over the limit → 429, key B still passes); without `key` the existing tests stay green.
- [ ] **Step 3: Run** → FAIL. **Step 4: Implement.** **Step 5: Run** → PASS. **Step 6: Commit** `feat(server): me writes, password change, session invalidation`

### Task A3.3: Users and API keys

**Files:**
- Create: `server/src/services/users-auth/users-admin.ts`, `server/src/services/users-auth/api-keys.ts`, `server/src/serializers/api-key.ts`, `server/test/users-auth/users-admin.test.ts`, `contract/cases/users.ts`, `contract/cases/api-keys.ts`
- Modify: `routes/api/users-auth.ts`, `server/src/serializers/user.ts` (`userToOldJSONForBrowser`; `userToOldJSONMinimal` is already there from S6)

**Interfaces:**
- Consumes: `invalidateJwtSessionsForUser` (A3.2), `hashPassword` (Plan 1), `ports.realtime`.
- Produces: `userToOldJSONForBrowser` (top).

- [ ] **Step 1: Contract cases**: `GET /users` (admin, user 403), `GET /users/:id` (self as user, other as user 403, unknown 404), `POST /users` (admin; duplicate username 400; non-admin 403), `PATCH /users/:id` (permissions, password change → sessions table, admin editing root 403, user editing self 403 per legacy middleware), `DELETE /users/:id` (self 400, root 403), `PATCH /users/:id/openid-unlink`, `/listening-sessions`, `/listening-stats` (self and admin); api-keys `GET` (admin), `POST` (name, `expiresIn`, `userId` of root as admin 403, as root ok; token value `allow`ed with reason "signed at a different second"), `PATCH` (`isActive`, root's key as admin 403), `DELETE` (admin can delete root's key: legacy quirk, case pins it).
- [ ] **Step 2: Unit test**: `update` emits `user_updated` to the acting admin (legacy quirk) and calls `invalidateJwtSessionsForUser` only on username/password change; `create` emits `user_added` to admins.
- [ ] **Step 3: Run** → FAIL. **Step 4: Implement.** **Step 5: Run** → PASS. **Step 6: Commit** `feat(server): users and API keys`

### Task A3.4: Auth settings and the "local auth disabled" contract case

**Files:**
- Create: `server/src/services/users-auth/auth-settings.ts`, `server/test/users-auth/auth-settings.test.ts`, `contract/cases/auth-settings.ts`
- Modify: `routes/api/users-auth.ts`, `server/porting/users-auth.md` (the local-auth row now points at the contract case)

**Interfaces:**
- Produces: `updateAuthSettings(patch: Record<string, unknown>): Promise<{ updated: boolean; serverSettings: unknown } | { error: string }>` — legacy `MiscController.js:693-791` validation (methods list, mobile redirect URI regex `^\w+://[\w\.-]+(/[\w\./-]*)*$`, `*` only alone, `authLoginCustomMessage` sanitized, empty strings to `null`). A3.4 has no OIDC hook: there is no `OidcService` yet, and legacy's `OidcAuthStrategy.init` does no network I/O, so saving OIDC settings needs no provider. A3.5 adds the `OidcService.reset()` call here (legacy `use/unuseAuthStrategy`).

- [ ] **Step 1: Contract cases**: `GET /auth-settings` (admin; user 403); `PATCH` valid change, invalid method (400), bad mobile URI (400), `*` with another URI (400); and the carried case "local auth disabled": `setup: [PATCH /auth-settings { authActiveAuthMethods: ['openid'], …valid OIDC fields with fixed URLs under http://127.0.0.1:1/ (never contacted) }]`, then `POST /login` as `anon` with valid `user` credentials → legacy's 500 page; plus re-enabling `local` in a second setup step → login works (`pairGroup` with the first).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS. **Step 5: Commit** `feat(server): auth settings and local-auth-disabled parity`

### Task A3.5: OIDC

**Files:**
- Create: `server/src/services/users-auth/oidc.ts`, `server/src/http/oidc-cookies.ts`, `contract/stubs/users-auth.ts`, `server/test/users-auth/oidc.test.ts`, `server/test/users-auth/oidc-redirects.test.ts`, `contract/cases/oidc.ts`
- Modify: `server/src/routes/oidc.ts` (the empty router S4 created), `server/src/routes/auth.ts` (`/logout`), `server/src/services/users-auth/auth-settings.ts` (A3.4: call `OidcService.reset()` when the active methods or OIDC settings change), `server/test/users-auth/auth-settings.test.ts`, `server/porting/users-auth.md` (remove the R19e "not ported" row; add rows below). `openid-client@6.9.1` is already installed (S3).

**Interfaces:**
- Consumes: S3 `getRequestOrigin`; `TokenService.createSessionTokens`, `userLoginResponse`, `ports.realtime.adminEmitter` (`user_added`), `UserService`; A3.4 `updateAuthSettings`.
- Produces: `class OidcService { reset(): void; startAuthorization(query: Record<string, string | undefined>, origin: RequestOrigin): Promise<OidcStep>; handleCallback(query: Record<string, string | undefined>, cookies: Record<string, string>, origin: RequestOrigin, client: ClientInfo): Promise<OidcStep>; handleMobileRedirect(query: Record<string, string | undefined>): OidcStep; getIssuerConfig(issuer: string): Promise<{ status: number; body: unknown }>; getEndSessionUrl(origin: RequestOrigin, idToken: string | undefined, authMethod: string | undefined): string | null }` with `RequestOrigin` = the return type of S3 `getRequestOrigin`, `type OidcStep = { redirect: string; cookies: OidcCookie[] } | { status: number; body: string | object; cookies: OidcCookie[] }` and `OidcCookie = { name: string; value: string | null; maxAge?: number; httpOnly?: boolean; sameSite?: 'Lax' | 'Strict'; secure?: boolean; path?: string }` (`value: null` clears it). The service never sees the Hono `Context` (index, "Services take plain inputs"); `routes/oidc.ts` reads query, cookies, `getRequestOrigin(c)` and `ClientInfo`, and writes the step with `http/oidc-cookies.ts` (signing `oidc_session`); `findOrCreateUserFromUserInfo(userInfo, settings): Promise<UserRow | null>` (legacy `User.findUserFromOpenIdUserInfo` + `createUserFromOpenIdUserInfo`, `models/User.js:220-340`), group and advanced-permission claim mapping (`OidcAuthStrategy.js:174-244`).

Decisions this task implements:
- express-session state (`oidc:<issuer host>` = `{ state, max_age, response_type, code_verifier, mobile, sso_redirect_uri }`) moves to one signed, HttpOnly, `SameSite=Lax`, 10-minute cookie `oidc_session` (HMAC-SHA256 with the token secret; spec §5.2 / call 4). The contract harness ignores `oidc_session` by name (S1, `IGNORED_COOKIES`), as it does `connect.sid`. Mobile state stays in an in-memory LRU keyed by `state`, TTL 10 min, like legacy. `auth_state`, `auth_cb`, `auth_method`, `openid_id_token` keep legacy's names, lifetimes and flags (`Auth.js:219-251, 443`).
- openid-client v6: build the `Configuration` from the stored settings without discovery (`new Configuration(serverMetadata, clientId, metadata, ClientSecretBasic(secret))`: v5 defaulted to `client_secret_basic`, v6 to `client_secret_post`), `id_token_signed_response_alg` from settings, 10 s timeout, and `allowInsecureRequests(config)` only when an endpoint is `http:` (v5 allowed plain HTTP; legacy users with HTTP issuers keep working; record the row). Use `buildAuthorizationUrl`, `authorizationCodeGrant` (with `pkceCodeVerifier`, `expectedState`), `fetchUserInfo`, `buildEndSessionUrl`.
- `/auth/openid/config` uses plain `fetch`, as legacy's axios call is unguarded (`OidcAuthStrategy.js:467`), with the one-line legacy reference comment. Unguarded by owner decision 1 (index, "Owner decisions (were open questions)": admin-set URLs keep legacy's behaviour).
- Legacy quirk `isMobile = session.mobile === true` (`Auth.js:424`): ported as is (mobile callback errors redirect like web); a row records it.
- The web redirect `?setToken=&accessToken=` stays (forced exception, Global Constraints).

- [ ] **Step 1: Stub identity provider** `contract/stubs/users-auth.ts`, issuer `{{stubOrigin}}/users-auth`, every key under `/users-auth/`: `/.well-known/openid-configuration`, `/authorize` (302 back with `code` and the given `state`), `/token` (checks `client_secret_basic` and the PKCE verifier; returns an RS256 `id_token` signed by a key generated at start), `/userinfo` (`sub`, `email`, `email_verified`, `preferred_username`, `groups`), `/jwks`, `/logout`.
- [ ] **Step 2: Unit tests** (new server only, against the stub started in-process): web login end to end (redirect → callback → 302 to `auth_cb` with tokens, `refresh_token` cookie); mobile login (`redirect_uri=audiobookshelf://oauth`, client `state`, `code_challenge_method=S256`; plain → 400; unknown redirect URI → 400; `mobile-redirect` → 302 to `audiobookshelf://oauth?code=…&state=…`, second use → 400 `State parameter mismatch`); auto-register on/off; match by email (unverified email denied), by username, already-linked denial; group claim `["Admin"]` → admin, no allowed group → 401, root demotion refused; advanced permissions claim applied; `oidc-redirects.test.ts`: `callback=//evil.example`, `/\evil`, `https://other.origin/audiobookshelf/`, `/notbase/x` all rejected, `/audiobookshelf/login` accepted (legacy `isValidWebCallbackUrl`, `OidcAuthStrategy.js:526-561`); `auth-settings.test.ts`: `updateAuthSettings` calls `reset()` once when `authActiveAuthMethods` or an `authOpenID*` field changes, and not for an unrelated change.
- [ ] **Step 3: Contract cases** `oidc: …` (`setup` enables OIDC against `{{stubOrigin}}/users-auth`): `GET /auth/openid` web → 302 (`headerMasks: { location: 'state=[^&]+|code_challenge=[^&]+' }`, reason "random per request") and its cookies; `response_type=token` 400; web with `?state` 400; mobile with a bad redirect URI 400; `/auth/openid/mobile-redirect` unknown state 400; `/auth/openid/callback` without session → web redirect / mobile 400; `/auth/openid/config` (admin with `issuer={{stubOrigin}}/users-auth`; user 403; missing issuer 400); `POST /logout` after a local login (`redirect_url: null`) and with `auth_method=openid` + `openid_id_token` cookies → stub end-session URL.
- [ ] **Step 4: Run** → FAIL. **Step 5: Implement.** **Step 6: Run** → PASS. **Step 7: Commit** `feat(server): OIDC login, mobile redirect, config discovery and logout`
