# Plan 2 · A4 Playback sessions, `/hls`, `/public`, shares

> Part of Plan 2. Read the index first: `docs/superpowers/plans/2026-12-08-plan-2-backend-api-areas.md` (Global Constraints, Review Focus, the Plan 3 seam, branches and merging), then the Interfaces blocks of the shared tasks in `2026-12-08-plan-2-shared.md` (S1–S7, referred to below by number). Branch `modernize/p2-playback`. Deviations go in `server/porting/playback.md`. Every task follows `server/PORTING.md` and ends with: `bun contract/src/run.ts --case <prefix>` for its prefixes (`play:`, `sessions:`, `public:`, `share:`, `hls:`) → no diffs, `cd server && bun test` → pass, `bunx tsc --noEmit -p server` and `-p contract` → clean, then its commit.

**Owns:** `server/src/routes/api/playback.ts`, `server/src/areas/playback.ts`, `server/src/services/playback/**`, `server/src/routes/public.ts`, `server/src/routes/hls.ts`, `server/test/playback/**`, `contract/cases/{play,sessions,public,share,hls}*.ts`, `contract/cases/pending/plan3/playback.ts`.

**Startup cleanup (P2-R11).** Legacy deletes every playback session of 3 seconds or less at startup (`legacy/server/Database.js:777-787`, in `cleanDatabase` (`:680`), called from `:392`; warns `Removed <n> sessions that were 3 seconds or less` when n > 0). A4 ports it in its area bag's `init()` (A4.1): `DELETE FROM playbackSessions WHERE timeListening <= 3`, the same log line. The contract fixture's sessions all last more than 3 s, so this cleanup leaves them in place on both servers.

**Produces for other areas** (`PlaybackArea`):
- `playbackSessions: PlaybackSessionService` with `sessions: OpenPlaybackSession[]`, `getStream(sessionId: string): StreamHandle | null`, `closeStaleOpenSessions(): Promise<void>` (Plan 3 cron), `removeSession(id: string): Promise<void>`. Plan 3's socket and cron code call these; A3/A8 read nothing from here.

## Inventory

Legacy: `routers/ApiRouter.js:118-119, 136, 235-244, 331-332`, `routers/PublicRouter.js`, `routers/HlsRouter.js`, `controllers/SessionController.js`, `ShareController.js`, `LibraryItemController.startPlaybackSession*`, `UserController.getOnlineUsers`, `managers/PlaybackSessionManager.js`, `objects/PlaybackSession.js`.

| Route | Legacy handler | Task |
|---|---|---|
| `POST /api/items/:id/play` | `LibraryItemController.startPlaybackSession` | A4.1 (transcode branch: `TranscodePort`) |
| `POST /api/items/:id/play/:episodeId` | `startEpisodePlaybackSession` | A4.1 |
| `GET /api/session/:id` | `SessionController.getOpenSession` | A4.1 |
| `POST /api/session/:id/sync` | `sync` | A4.1 |
| `POST /api/session/:id/close` | `close` | A4.1 |
| `GET /public/session/:id/track/:index` | `SessionController.getTrack` (no auth) | A4.1 |
| `GET /api/sessions` | `getAllWithUserData` | A4.2 |
| `DELETE /api/sessions/:id` | `delete` | A4.2 |
| `GET /api/sessions/open` | `getOpenSessions` | A4.2 |
| `POST /api/sessions/batch/delete` | `batchDelete` | A4.2 |
| `POST /api/session/local` | `syncLocal` | A4.2 |
| `POST /api/session/local-all` | `syncLocalSessions` | A4.2 |
| `GET /api/users/online` | `UserController.getOnlineUsers` | A4.2 |
| `POST /api/share/mediaitem` | `ShareController.createMediaItemShare` | A4.3 |
| `DELETE /api/share/mediaitem/:id` | `deleteMediaItemShare` | A4.3 |
| `GET /public/share/:slug` | `getMediaItemShareBySlug` | A4.3 |
| `GET /public/share/:slug/track/:index` | `getMediaItemShareAudioTrack` | A4.3 |
| `GET /public/share/:slug/cover` | `getMediaItemShareCoverImage` | A4.3 |
| `GET /public/share/:slug/download` | `downloadMediaItemShare` | A4.3 |
| `PATCH /public/share/:slug/progress` | `updateMediaItemShareProgress` | A4.3 |
| `GET /hls/:stream/:file` | `HlsRouter.streamFileRequest` (no auth) | A4.4 (blocked on Plan 3 beyond the 404) |

Route order: `/sessions/open` and `/sessions/batch/delete` before `/sessions/:id`; `/session/local*` before `/session/:id` (legacy order; pin with a test). `/users/online` is mounted before the users-auth router (S4).

### Task A4.1: Playback session core (start, sync, close, track)

**Files:**
- Create: `server/src/services/playback/sessions.ts`, `server/src/services/playback/devices.ts`, `server/test/playback/sessions.test.ts`, `contract/cases/play.ts`, `contract/cases/pending/plan3/playback.ts`
- Modify: `routes/api/playback.ts`, `routes/public.ts`, `areas/playback.ts` (the service lives in the area bag; nothing outside the area's files changes)

**Interfaces:**
- Consumes: S6 `requireLibraryItem`, `playbackSessionToOldJSON`, `OpenPlaybackSession`, `mediaProgressToOldJSON`; S3 `sendFile`, `xAccelResponse`, `getAudioMimeTypeFromExtname`; `ports.transcode`, `ports.realtime`; Plan 1 `getClientIp`.
- Produces: `class PlaybackSessionService { sessions: OpenPlaybackSession[]; startSessionRequest(user: AuthedUser, item: LibraryItemExpanded, episodeId: string | null, body: Record<string, unknown>, client: ClientInfo): Promise<unknown>; getStream(sessionId: string): StreamHandle | null; syncSession(user, session, body): Promise<unknown>; closeSession(user, session, body): Promise<void>; removeSession(id): Promise<void>; closeStaleOpenSessions(): Promise<void>; getDeviceInfo(client: ClientInfo, deviceInfo: Record<string, unknown> | undefined): Promise<DeviceRow>; syncLocalSession(user, session, deviceInfo): Promise<unknown>; syncLocalSessions(user, sessions, deviceInfo): Promise<unknown> }` (legacy `PlaybackSessionManager.js`). No method takes the Hono `Context` (index, "Services take plain inputs"): the route builds `ClientInfo` (Plan 1 `getClientIp` + `user-agent`) and answers `json(c, …)` with the returned session JSON (legacy `toJSONForClient`). Direct play vs transcode: `forceDirectPlay || (!forceTranscode && canDirectPlay(supportedMimeTypes))` (`PlaybackSessionManager.js:321`, `Book.js:278`, `Podcast.js:302`); the transcode branch calls `ports.transcode.openStream` (no-op: rejects with `PortNotReadyError`).

- [ ] **Step 1: Contract cases** (`mutates`, `pairGroup: 'play'` so start → sync → close run on one pair; `allow` on the session `id`, `startedAt`, `updatedAt`, `date`, `dayOfWeek`, `timeListening`-derived timestamps, each with its reason): start direct play on `Book Solo` and on the podcast episode as `user` with `supportedMimeTypes` covering the files, `forceDirectPlay`, missing episode (404), episode on a book (400), item without audio (`Ebook Only`, 404), `tagged` on a hidden item (403); `GET /session/:id` (owner, other user 403, unknown 404); `sync` with `currentTime`/`timeListened` (`dbTables: ['playbackSessions','mediaProgresses']`); `close` with and without a body; `GET /public/session/:id/track/1` as `anon` (Range cases as in A2.2), bad index (400), closed session (404). The transcode start (no `supportedMimeTypes`) goes to `pending/plan3/playback.ts`.
- [ ] **Step 2: Unit tests** with recording ports: `sync` emits `user_item_progress_updated` to the user; `close` emits `user_stream_update` to admins and `user_session_closed` to the owner; a session with no listening time is not saved (legacy `saveSession`); device row reuse by `deviceId`.
- [ ] **Step 3: Run** → FAIL. **Step 4: Implement.** **Step 5: Run** → PASS. **Step 6: Commit** `feat(server): playback session start, sync, close and public tracks`

### Task A4.2: Session admin, local sync, online users

**Files:**
- Create: `server/src/services/playback/session-admin.ts`, `server/test/playback/session-admin.test.ts`, `contract/cases/sessions.ts`
- Modify: `routes/api/playback.ts`

**Interfaces:**
- Consumes: A4.1 service; S6 `userToOldJSONMinimal` (`serializers/user.ts`; returns `{ id, username }`, legacy's shape for `/sessions` and `/sessions/open`: there is no `User.toOldJSONMinimal`, P2-R11); `ports.realtime.getUsersOnline`; S7 `ShareRegistry.openSharePlaybackSessions`.

- [ ] **Step 1: Contract cases**: `GET /sessions` as admin (`user=<id>`, `itemsPerPage`, `page`, `sort`, `desc`) and as user (404, not 403); `GET /sessions/open` (admin: empty in both servers when nothing is open; user 404); `DELETE /sessions/:id` (owner with `delete`, other user 403, unknown 404), `POST /sessions/batch/delete` (admin; user 403; empty 400); `POST /session/local` and `/local-all` (`mutates`, `dbTables: ['playbackSessions','devices','mediaProgresses']`, a legacy `play_local_…` id); `GET /users/online` (admin: `{ usersOnline: [], openSessions: […] }` after starting a session in `setup`; user 403).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS. **Step 5: Commit** `feat(server): session admin, local session sync, online users`

### Task A4.3: Media item shares

**Files:**
- Create: `server/src/services/playback/shares.ts`, `server/test/playback/shares.test.ts`, `contract/cases/share.ts`, `contract/cases/public-share.ts`
- Modify: `routes/api/playback.ts`, `routes/public.ts`

**Interfaces:**
- Consumes: S7 `ShareRegistry` (`findBy*` return legacy's stripped, client-safe copy: no `pash`, `userId`, `extraData`; `add()` stores the creation-shaped object), `mediaItemShareToJSON`, `mediaItemShareToJSONForClient`, `MediaItemShareJSON`; S3 `sendFile`, `zipResponse`, `xAccelResponse`; A4.1 session construction for share sessions (kept in `openSharePlaybackSessions`, never saved).

- [ ] **Step 1: Contract cases**: `POST /share/mediaitem` (admin, 201; user 403; duplicate 409; unknown item 404; bad `expiresAt` 400) and `DELETE /share/mediaitem/:id` (204; 404); `GET /public/share/:slug` for the fixture share as `anon` (sets `share_session_id`; the harness compares cookie names and flags, not values), unknown slug 404 (expiry is covered by the unit tests: legacy refuses to create an already expired share, so a contract case cannot set one up); with a valid cookie: `/track/1` (Range), `/cover`, `/download` (single file; and the zip for a multi-file item share created in `setup`), `PATCH /progress` (204); each without the cookie (404).
- [ ] **Step 2: Unit tests**: an expiring share removes itself and emits `share_closed` to admins; `getMediaItemShareBySlug` on an expired share removes it lazily; a cookie that is not a v4 UUID is cleared.
- [ ] **Step 3: Run** → FAIL. **Step 4: Implement.** **Step 5: Run** → PASS. **Step 6: Commit** `feat(server): media item shares and public share routes`

### Task A4.4: `/hls`

**Files:**
- Create: `server/test/playback/hls.test.ts`, `contract/cases/hls.ts`
- Modify: `routes/hls.ts`, `contract/cases/pending/plan3/playback.ts`

**Interfaces:**
- Consumes: `ports.transcode.getStream`, `ports.realtime.emitter('stream_reset', …)`; S3 `sendFile`; `config.metadataPath` (`streams/`).

- [ ] **Step 1: Contract case**: `GET /hls/<unknown>/output.m3u8` as `anon` → 404. Pending (Plan 3): a live stream's `.m3u8`, a `.ts` segment, a missing segment triggering `stream_reset`, `..%2F` traversal → 400, `.mp3` extension → 400.
- [ ] **Step 2: Unit tests** (fake `TranscodePort` with a temp stream dir): traversal `../../config/absdatabase.sqlite` → 400 (legacy `validateStreamFilePath`); `.txt` → 400; existing `.ts` → file with send headers; missing `.ts` while not resetting → `checkSegmentNumberRequest` called and `stream_reset` emitted when it returns a time; 404.
- [ ] **Step 3: Run** → FAIL. **Step 4: Implement** legacy `HlsRouter.streamFileRequest` exactly (order: stream lookup 404, path check 400, extension 400, existence). **Step 5: Run** → PASS. **Step 6: Commit** `feat(server): hls file route on the transcode port`
