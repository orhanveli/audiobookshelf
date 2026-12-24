# Plan 4 — Admin and account (Tasks 12–14)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

Index, Global Constraints, Review Focus and the **Area task template**: `docs/superpowers/plans/2026-12-08-plan-4-react-frontend.md`. Shared interfaces: `2026-12-08-plan-4-foundation.md` (Task 1) and `2026-12-08-plan-4-ui-kit-and-shell.md` (Tasks 2–3). Tasks 12 and 13 are wave B; Task 14 is wave C (after Tasks 6 and 9 merge). "Legacy" paths are under `legacy/client/`, "Owns" paths under `client/src/`. Request bodies not spelled out here are the legacy file's, read during template step 1. The config layout (`config.tsx`, `ConfigSideNav`, `SettingsContent`) already exists from Task 3.

---

### Task 12: Config A — server settings, libraries, users, sessions, API keys

**Legacy:** `pages/config/{index,libraries,sessions}.vue`, `pages/config/users/{index,_id/index,_id/sessions}.vue`, `pages/config/api-keys/index.vue`, `components/modals/libraries/*.vue` (EditModal, EditLibrary, LazyFolderChooser, LibrarySettings, LibraryScannerSettings, ScheduleScan, LibraryTools), `components/tables/library/{LibrariesTable,LibraryItem}.vue`, `components/tables/{UsersTable,ApiKeysTable}.vue`, `components/modals/{AccountModal,ApiKeyModal,ApiKeyCreatedModal,ListeningSessionModal}.vue`, `components/modals/Dialog.vue` use in `tables/library/LibraryItem.vue` and `components/prompt/Dialog.vue` use in `pages/config/index.vue`.

**Owns:** the pages above under `pages/config/` (and their route files: legacy `asyncData` redirects in `beforeLoad`), `components/modals/libraries/*.tsx`, `components/tables/library/*.tsx`, `components/tables/{UsersTable,ApiKeysTable}.tsx`, `components/modals/{AccountModal,ApiKeyModal,ApiKeyCreatedModal,ListeningSessionModal}.tsx`, `api/{users,sessions,api-keys}.ts`, `client/scripts/parity/routes/config-a.ts`.

**Interfaces:** Consumes Task 1 (`useSession` `serverSettings` + `setServerSettings`, `qk.libraries`, `usePresence`, `api`, `toast`, `bus 'play-item'`), Task 2 (`MultiSelect`, `ToggleSwitch`, `Dropdown`, `CronExpressionBuilder`, `MediaIconPicker`, `modals/Dialog` (library row action list), `prompt/Dialog` (purge-cache confirm), `OnlineIndicator`, `PreviewCover`), Task 1 (`updateServerSettings`). Produces nothing shared.

**Tests:**
- Server settings page: each toggle → `updateServerSettings` with the single key, success/error toasts like legacy; sorting prefixes → `PATCH /api/sorting-prefixes`; purge cache → `prompt/Dialog` confirm → `POST /api/cache/purge`; purge items cache → `POST /api/cache/items/purge`; date/time format and language dropdowns use `lib/constants` lists and `languageCodeOptions`.
- Libraries: drag reorder (dnd-kit) → `POST /api/libraries/order` with the legacy body; create → `POST /api/libraries`; edit → `PATCH /api/libraries/:id`; delete via the row's `modals/Dialog` action list (mobile) → `DELETE /api/libraries/:id`; match all → `/api/libraries/:id/matchall`; scan / force rescan → `/api/libraries/:id/scan` with legacy's `force` query; folder chooser → `GET /api/filesystem?path=&level=`; tools → `/api/libraries/:id/remove-metadata?ext=` (each method as in the legacy file); socket `library_added` adds the row (through Task 3's handler).
- Users: list `GET /api/users?include=latestSession` with online dots from `usePresence`; create/edit in `AccountModal` → `POST /api/users` / `PATCH /api/users/:id` (permissions, library access, tags from `GET /api/tags`), OpenID unlink; delete.
- User detail: `GET /api/users/:id`, `/listening-sessions?page=0&itemsPerPage=10`, `/listening-stats`; user sessions page paging.
- Sessions: filters and paging → `GET /api/sessions?<params as legacy>`; open sessions `GET /api/sessions/open`; batch delete → `POST /api/sessions/batch/delete`; session modal close → `POST /api/session/:id/close`, delete → `DELETE /api/sessions/:id`; play from a session → `bus 'play-item'` with its time.
- API keys: list, create (`ApiKeyCreatedModal` shows the token once, copy button), edit active/expiry, delete — `/api/api-keys[/:id]`.

**Parity routes:** each page above for `root`; `/config/users` for `admin`; library edit modal on each tab; account modal (new and edit); API-key created modal; listening session modal; non-admin `user` visiting `/config` (redirect behaviour like legacy).

- [ ] Run the area template steps 1–8. Commit `feat(client): server, library, user, session and api-key settings`.

---

### Task 13: Config B — backups, authentication, email, notifications, RSS feeds, log, stats, metadata utils

**Legacy:** `pages/config/{backups,authentication,email,notifications,rss-feeds,log,stats}.vue`, `pages/config/item-metadata-utils/{index,genres,tags,custom-metadata-providers}.vue`, `components/tables/{BackupsTable,CustomMetadataProviderTable}.vue`, `components/modals/{BackupScheduleModal,AddCustomMetadataProviderModal}.vue`, `components/modals/emails/EReaderDeviceModal.vue`, `components/modals/notification/NotificationEditModal.vue`, `components/cards/NotificationCard.vue`, `components/modals/rssfeed/ViewFeedModal.vue`, `components/stats/{DailyListeningChart,Heatmap,YearInReviewBanner,YearInReview,YearInReviewServer,YearInReviewShort}.vue`.

**Owns:** the pages above (and their route files: legacy `asyncData` redirects in `beforeLoad`), the tables, modals, card and stats components listed, `api/{backups,auth-settings,emails,notifications,feeds,metadata-utils,stats}.ts`, `client/scripts/parity/routes/config-b.ts`.

**Interfaces:** Consumes Task 1 (`useSocketEvent`, `useSocket().socket` for `set_log_listener` / `remove_log_listener`, `useSearchProviders` invalidation, `apiFetch` with `FormData`, `downloadFile`, `apiUrl`), Task 2 (`RichTextEditor`, `CronExpressionBuilder`, `MultiSelect`, `prompt/Dialog` (the `BackupsTable` apply confirm)), and Task 1 `updateServerSettings`. Produces nothing shared.

**Tests:**
- Backups: list `GET /api/backups`; create `POST /api/backups`; upload `POST /api/backups/upload` (`FormData`); apply → confirm → `GET /api/backups/:id/apply` (method as legacy) and the page waits for `backup_applied` (reload); delete; download link `apiUrl('/api/backups/:id/download')` with the legacy auth handling (if legacy put `?token=` in this URL, it is a credential-in-URL exception: add the ledger row); backup path → `/api/backups/path` (method and body as `backups.vue`); schedule modal → `updateServerSettings({ backupSchedule })`.
- Authentication: `GET /api/auth-settings`; OpenID issuer discovery → `GET /auth/openid/config?issuer=<url>` fills the endpoints; save → `PATCH /api/auth-settings` with the legacy body; validation messages as legacy; login custom message edited in `RichTextEditor`.
- Email: `GET /api/emails/settings`, save `PATCH /api/emails/settings`, test `POST /api/emails/test`; e-reader devices add/edit/delete through `POST /api/emails/ereader-devices` with the full list (legacy) and user restrictions from `GET /api/users`.
- Notifications: `GET /api/notifications`, enable/disable and settings `PATCH /api/notifications`; create/edit/delete in the modal (`/api/notifications[/:id]`), test button as legacy; socket `notifications_updated` refreshes.
- RSS feeds: `GET /api/feeds`; close → `POST /api/feeds/:id/close`; view modal shows the feed URL and copy button.
- Log: `GET /api/logger-data`; on mount emits `set_log_listener` with the log level, listens to `log`, emits `remove_log_listener` on unmount; level filter and search like legacy; auto-scroll.
- Stats: `GET /api/me/listening-stats`; daily chart, heatmap and year-in-review render from a fixture payload; the year-in-review test stubs `HTMLCanvasElement.prototype.getContext` (jsdom has no canvas; no canvas package is added) and asserts the canvas width/height constants equal legacy's; the drawn image is checked visually by the Task 13 parity route.
- Metadata utils: genres and tags list/rename (`POST /api/genres/rename`, `POST /api/tags/rename`)/delete (`DELETE /api/genres/:encoded`, `/api/tags/:encoded` using `encode`); custom providers list `GET /api/custom-metadata-providers`, add `POST`, delete `DELETE /api/custom-metadata-providers/:id`, both invalidate `qk.searchProviders()`.

**Parity routes:** each page above for `root`; backup schedule modal; notification edit modal; e-reader device modal; add custom provider modal; RSS view modal; stats page for `user` (fixture has progress) including the year-in-review section.

- [ ] Run the area template steps 1–8. Commit `feat(client): backups, auth, email, notifications, feeds, log, stats and metadata settings`.

---

### Task 14: Account, upload, batch edit, public share (wave C)

**Legacy:** `pages/{account,upload/index,batch/index,share/_slug}.vue`, `components/modals/emails/UserEReaderDeviceModal.vue`, `components/cards/ItemUploadCard.vue`, `components/tables/UploadedFilesTable.vue`, `mixins/uploadHelpers.js`.

**Owns:** `pages/{account,upload/index,batch/index,share/$slug}.tsx` (and their route files: legacy redirects in `beforeLoad`), `components/modals/emails/UserEReaderDeviceModal.tsx`, `components/cards/ItemUploadCard.tsx`, `components/tables/UploadedFilesTable.tsx`, `lib/upload-helpers.ts`, `api/upload.ts`, `client/scripts/parity/routes/account.ts`.

**Interfaces:** Consumes Task 1 (`logout`, `disconnectSocket`, `useSession`, `useUiStore().selectedMediaItems`, `refreshAccessToken`, `setLanguageCode`, `sanitizeFilename`, `Constants.SupportedFileTypes`), Task 6 (`BookDetailsEdit`/`PodcastDetailsEdit` with `onChange({ libraryItemId, hasChanges })`, `onSubmit` and the handle `getDetails()`, `getTitleAndAuthorName()`, `mapBatchDetails(details, mapType?)`), Task 9 (`PlayerUi`, `PlayerUiHandle`, `LocalAudioPlayer`, `AudioTrack`).

**Design decisions:**
- Upload progress: legacy uses axios `onUploadProgress`, which `fetch` cannot report. `api/upload.ts` exports `uploadWithProgress(path: string, form: FormData, onProgress: (loaded: number, total: number) => void): Promise<unknown>` built on `XMLHttpRequest` with the same `Authorization` header; on 401 it calls `refreshAccessToken()` once and retries once.
- Share page runs without a session (blank layout outside `_authed`, so no `SocketProvider` is mounted), plays through `LocalAudioPlayer` on the `/public/share/:slug/track/...` URLs the share payload gives, and handles its own hotkeys like legacy (it emitted `player-hotkey` itself).

**Tests:**
- Account: change password → `PATCH /api/me/password` (mismatch and empty validation like legacy); language select → `setLanguageCode` and re-render; e-reader devices → `POST /api/me/ereader-devices`; auth sessions list `GET /api/me/sessions?page=&itemsPerPage=` and revoke `DELETE /api/me/sessions/:id`; logout → socket disconnected, localStorage `token` removed, collections/playlists caches cleared, `POST /logout` (or `?allDevices=1`), then `redirect_url` followed if present else `/login`.
- Upload: `lib/upload-helpers.test.ts` ports `uploadHelpers.js` — a dropped tree with multi-item folders, a single item, and loose audio files each give the legacy item list (title/author/series from the last three path segments for books, title from `dirs[1] || dirs[0]` for podcasts); picker input grouped by `webkitRelativePath`; unsupported files ignored. Page: path check `POST /api/filesystem/pathexists`; upload sends the legacy `FormData` fields to `POST /api/upload` per item with progress shown; library/folder dropdowns; auto-fetch metadata toggle.
- Batch: on mount `POST /api/items/batch/get` with the selected ids (legacy body) (empty selection → legacy redirect); apply-to-all fields → each form's `mapBatchDetails(details, mapType)` (`overwrite` and `append` like `batch/index.vue:353-381`); save collects `getDetails()` per form and sends only the items with `hasChanges` → `POST /api/items/batch/update` with the legacy array; no form with changes → `ToastNoUpdatesNecessary` warning and no request (`batch/index.vue:435-444`).
- Share: `GET /public/share/:slug[?t=<seconds>]`; play builds tracks and starts at `t` or the saved time; progress → `PATCH /public/share/:slug/progress` on the legacy cadence; cover `/public/share/:slug/cover` and download link `/public/share/:slug/download` under the base path; 404 share shows the legacy message; Space toggles play.

**Parity routes:** account (`user`), upload (book and podcast library selected, with 2 dropped items staged via `setInputFiles`), batch with 2 selected items (`root`), share page (anon) for the fixture share.

- [ ] Run the area template steps 1–8. Commit `feat(client): account, upload, batch edit and public share`.
