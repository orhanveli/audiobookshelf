# Porting the legacy client

How `legacy/client` (Nuxt 2 / Vue 2) maps to `client/` (React 19, Vite, TanStack Query/Router, Zustand). State destinations are in `STATE-MAPPING.md`. Legacy is the oracle: when this file and legacy disagree, legacy wins.

## Conventions

- **File mirroring.** A legacy component `components/<dir>/<Name>.vue` becomes `src/components/<dir>/<Name>.tsx`; a page `pages/<path>.vue` becomes the route file under `src/routes/` with the same URL. Tests sit next to the file as `<Name>.test.tsx`.
- **Props.** `v-model` on inputs → `value` + `onChange(value)`; on modals → `open` + `onOpenChange(open)`. `.sync` props → `x` + `onXChange`. `$refs` method calls → `forwardRef` + `useImperativeHandle`, only where the parent calls methods. `Vue.extend` mounting (hand-made bookshelf cards) → plain components under TanStack Virtual. `v-click-outside` → Radix outside-click or `useClickOutside`.
- **`$toast`** → `lib/toast.ts` (Task 2). **`$strings`** → `useStrings()`; outside React `getString()`. **`$axios`** → `api` / `apiFetch` from `lib/http.ts` (the only way to call the server). **`$root.socket.on`** → `useSocketEvent`. **`$eventBus`** commands → `lib/bus.ts`; everything else → a store or the Query cache.
- **Query keys per area.** Shared keys are in `api/keys.ts` (`qk`); an area adds keys under its own root in its own `api/<area>.ts`, and payload types in `api/types/<area>.ts` (no `any` outside `test/`). Items are written with a prefix write: `queryClient.setQueriesData({ queryKey: ['items', id] }, item)`.
- **Frozen shared files.** After Task 3, every file Tasks 1–3 created or modified is frozen: `client/package.json`, `bun.lock`, `api/keys.ts`, the Task 1 `api/types/*`, `api/libraries.ts`, `stores/*`, the Task 1–3 `lib/*`, `components/ui/*`, `routes/__root.tsx`, `routes/_authed.tsx`, `routes/_authed/library/$library/route.tsx`, `routeTree.gen.ts`, `scripts/parity/*` (except `routes/<area>.ts`). An area that needs a change there says so in its report; the coordinator applies it. New files are not frozen. This file is frozen except that each task appends rows under its own Ledger heading.
- **Strings, base path, browser state.** `src/strings/*.json` are byte-for-byte copies of legacy's; never edit them. Every asset and API URL goes through `routerBasePath` (`apiUrl()`, `covers.ts`, Vite `base`). localStorage keys and JSON shapes stay legacy's (`token`, `userSettings`, `lang`, `volume`, `playerQueueAutoPlay`, `absDeviceId`, `ereaderSettings`, `ebookLocations-<itemId>`, `versionData`, `lastVerCheck`, `ignoreVersion`).

## Dev workflow

- Legacy server: `bun client/scripts/dev-legacy.ts` (Task 3; fixture data, prints origin and logins) or `cd legacy && npm run dev` (port 3333). New client: `ABS_SERVER_URL=<legacy origin> bun run --cwd client dev` (Vite on port 3000; default target `http://localhost:3333`); once Plan 2 areas land, point `ABS_SERVER_URL` at `bun server/src/index.ts`.
- The Vite dev and preview servers proxy only the legacy server paths, with anchored RegExp keys (`^${base}/(api|public|hls|auth|feed)/`, `^${base}/(status|logout|init)(\?|$)`, `^${base}/login(\?|$)` with a bypass that leaves `GET` to the SPA, `^${base}/socket\.io/` with `ws: true`). A plain prefix key such as `${base}/login` would send the app's own login page to legacy. Gates: `bun run --cwd client test`, `bun run --cwd client typecheck`, `bunx prettier --check client/src client/*.ts`, `ROUTER_BASE_PATH=/abs bun --bun run --cwd client build`.

## Ledger (deviations, dropped dead code, legacy bugs kept; each task appends only under its own heading)

### Tasks 1–3

| Where | Legacy | Here | Why |
| --- | --- | --- | --- |
| `lib/http.ts` token refresh | `plugins/axios.js:43,71` marks only the first 401 request `_retry`, so queued retries could start another refresh; a refresh answer without a token left queued requests waiting forever | Every request retries once; a retried 401 rejects without a second refresh; an answer without a token is a failed refresh (all waiters reject, session cleared, `onAuthFailure`) | Not user-visible; no refresh loop, no hung requests |
| `lib/format.ts` `secondsToTimestamp(s, includeMs)` | Milliseconds computed from the remaining seconds minus the whole input: wrong past one minute (`3661.25` → `1:01:01.750`) | Fixed: milliseconds = fraction of the input (`1:01:01.250`) | User-visible legacy bug |
| `lib/i18n.ts` Norwegian (`no`) | Asks date-fns for locale `no`, which does not exist (`nb` does), so dates keep the previous language's format | Fixed: maps to `nb` | User-visible legacy bug |
| `lib/version-check.ts` cache | Compares `versionData.version`, a field it never stores, so it re-checks GitHub on every call once data is saved (the 5-minute cache never took effect) | Fixed: compares the stored `currentVersion`, so a check within 5 minutes uses the saved data | Fewer GitHub requests; no user-visible change |
| `lib/sanitize.ts`, `lib/random-id.ts` | `Buffer.byteLength(_, 'utf16le')`, `path.extname`, `nanoid` | Same UTF-16 counting, a port of Node's posix `extname`, same alphabet and length on `crypto.getRandomValues` | Browser has no `Buffer`; not a dependency |
| `stores/ui.previousPath`, `stores/player.setQueueItems` | `setPreviousPath`, `setPlayerQueueItems` are never committed | Kept | Task 1 interface names them |
| `libraries` `loadFolders`, `listeners`; `globals.setSelectedAuthor`; `scanners.checkPodcastProviderExists`; `tasks.removeTask` | Never called | Dropped: dead |  |
| `lib/i18n.ts` `setLanguageCode`, `lib/encode.ts` `decode` | Every date-fns locale was bundled, so it could not fail or race; the Buffer polyfill dropped non-base64 characters and never threw | Locales load lazily: a failed chunk keeps the old date locale but still switches the strings, the last call wins; `decode` strips invalid characters before `atob` | Smaller main chunk; a hand-edited `?filter=` must not crash |
| `api/libraries.ts` `addUpdateLibrary` | Pushed onto the array; `libraries/load` decided by `lastLoad`, so the full list still loaded | Does nothing while `qk.libraries()` is not cached, so the first `useLibraries()` fetches the full list | A seeded one-item list looked fresh for 5 minutes |
| `styles/app.css` toast offsets | `.app-bar*` / `.no-bars` padding on vue-toastification containers | Dropped here; Sonner offsets in Task 2 | Different toast library |
| `components/modals/Modal.tsx` Escape | The layout's keydown sent Escape to the open modal through `modal-hotkey`, except while an input, select, textarea, trix editor or button had focus; dropdown menus ignored Escape. With a menu open its trigger button had focus, so Escape did nothing | Escape closes only the innermost open layer (menu, popover, inner modal), through Radix's layer stack; a second Escape closes the modal. Ignored while typing in an input, select, textarea or trix editor, but not on a focused button (a closed menu returns focus to its trigger) | Coordinator ruling P4-R8; the layout's `modal-hotkey` Escape is not needed by Modal |
| `router.tsx` search params | `$route.query` values are strings, Vue Router 3 `encode` | Custom `parseSearch` / `stringifySearch`: strings only (first value of a repeated key), same encoding; TanStack's default would turn `1`, `true` and JSON into numbers, booleans and objects | `?filter=` / `?desc=1` round-trip as legacy wrote them |
| `pages/login.tsx` `?redirect=` | `$router.replace(redirect)`: Vue Router resolves any value as an app path | Followed only when it starts with `/` (not `//` or `/\`); otherwise the default library | TanStack `navigate({ href })` leaves the app for `https://…` (open redirect) |
| `components/app/ConfigSideNav.tsx` active marker | The yellow bar compares `route.iod` (typo for `id`), so it never shows | Not rendered | Dead: never visible |
| `lib/global-socket-handlers.ts` `stream_error` | Toast reads `payload.errorMessage`; the server sends `error`, so it says `Stream Failed: undefined` | Kept | Legacy bug kept (server payload is the contract) |
| `lib/global-socket-handlers.ts` `playlist_*` | `numUserPlaylists` counts the client's `userPlaylists` array (loaded only by the add-to-playlist modal and the playlist page, emptied on library change): +1 for a playlist not in it, the array's length after a removal, not the server's count | Kept: the loaded Query list when cached, otherwise the ids seen from socket events for the current library (the Query list stays unloaded) | Legacy behaviour kept |
| `components/modals/changelog/ViewModal.tsx` | `v-html` of `marked.parse(release notes)`: GitHub release notes injected unsanitized | Fixed: the marked HTML goes through `sanitizeHtml` (`lib/sanitize.ts`, allowlist: text formatting, headings, lists, links, code, tables, images; no scripts, styles, frames, forms, event handlers or non-http(s)/mailto URLs). Without marked the notes show as plain text and the failure is logged | P4-R11: XSS-safe default, like P4-R7 |
| `lib/hotkeys.ts` | `modal-hotkey` Escape went to the open modal | Still emitted; Modal does not listen (P4-R8), so only the listeners Task 6+ add see it | Bus contract unchanged |
| `api/libraries.ts` `useLibrary` | `libraries/fetch` result kept in Vuex until the next `fetch` | `staleTime: Infinity` (`ensureLibrary` refreshes it on library change; socket events patch it) | SideRail and the filter inputs must not refetch per mount |
| `components/app/Appbar.tsx` `isHttps` | `process.env.NODE_ENV === 'development'` counts as secure | `import.meta.env.DEV` | Same rule |

### Task 4

| Where | Legacy | Here | Why |
| ----- | ------ | ---- | --- |

### Task 5

| Where | Legacy | Here | Why |
| --- | --- | --- | --- |
| Item download (`/api/items/<id>/download?token=…`, item page) and file downloads (`/api/items/<id>/file/<ino>/download?token=…`, tracks, library and ebook file tables) | Access token in the query | Same | Credential-in-URL exception: a plain link download cannot send a header and the legacy server reads `?token` there (the main exceptions table is frozen; coordinator to copy this row there) |
| `pages/item/_id/index.vue` `clearDownloadQueue` | After a successful clear it empties a misspelt field (`episodeDownloadQueued`), so the queue banner stays until socket `episode_download_queue_cleared` | Same: the banner clears on the socket event only | Legacy behaviour kept |
| `pages/item/_id/index.vue` `playItem` (podcast) | With every episode filtered out of the table (for example filter "Complete" with none finished) it reads `[0].id` of an empty list and throws | Does nothing | Console-only exception fixed by not throwing |
| `pages/item/_id/index.vue` delete failure toast | `$strings.ToastItemDeleteFailed` is not a string key, so the error toast has no text | `toast.error('')` | Legacy bug kept (empty error toast) |
| `tables/podcast/LazyEpisodeRow.vue` queue button | `aria-label` from `LabelRemoveFromPlayerQueue` / `LabelAddToPlayerQueue`, which are not string keys, so no label | No `aria-label` | Same output as legacy |
| `tables/podcast/LazyEpisodesTable.vue` | One empty `h-44` placeholder div per episode, rows mounted with `Vue.extend` into the visible ones from the page wrapper's scroll and the window height | TanStack Virtual against `#item-page-wrapper`: only the visible rows (plus 2) exist; the visible range still uses the window height and the row height measured from the first row | Design decision (brief); same look |
| `pages/item/_id/index.vue` `playItem` payload | `startTime: null` without a bookmark | `startTime: undefined` | The frozen `PlayItemRequest.startTime` is `number` or absent; both mean "from the saved position" |
| `modals/rssfeed/OpenCloseModal.vue` `serverAddress` | `process.env.serverUrl` in dev (the client ran on another port than the server) | Always `window.origin` | The Vite dev server proxies `/feed/` to the API server, so the origin is right in dev too |
| `modals/ShareModal.vue` URL and expiry preview | `v-html` of a string with `<strong>{0}</strong>`, the typed slug inserted raw | The slug and date are HTML-escaped before insertion | Self-XSS from the slug input; same output for every valid slug |
| `content/LibraryItemDetails.vue` `durationPretty` | Branches on `this.audioFile`, which the component never defines | Branches dropped | Dead: always `undefined` |
| `tables/AudioTracksTableRow.vue` | `track.audioFile.codec` / `.bitRate` throw when no audio file matches the track's path | Empty codec, `0 Bytes` bitrate | Console-only exception fixed by not throwing |
| `pages/item/_id/index.vue` description, `LazyEpisodeRow.vue` subtitle | `v-html` of the item description and the episode subtitle/description (server- or feed-provided HTML) | Same (`dangerouslySetInnerHTML`), not run through `sanitizeHtml` | P4-R12: rendered as legacy does; `sanitizeHtml` is scoped to the changelog |

### Task 6

| Where | Legacy | Here | Why |
| ----- | ------ | ---- | --- |

### Task 7

| Where | Legacy | Here | Why |
| ----- | ------ | ---- | --- |

### Task 8

| Where | Legacy | Here | Why |
| ----- | ------ | ---- | --- |

### Task 9

| Where | Legacy | Here | Why |
| --- | --- | --- | --- |
| `MediaPlayerContainer` `streamProgress`, `streamClosed`, `streamError`; `PlayerUi.setChunksReady`; the track bar's chunk rendering | Compared against a non-existent `currentStreamId`, so never ran; `setChunksReady` only called from `streamProgress` | Dropped: dead | Index "Known dead". `stream_error`'s toast stays in `lib/global-socket-handlers.ts` (Task 3) |
| `MediaPlayerContainer.sessionOpen`, `PlayerHandler.prepareOpenSession` | "temporarily unused": nothing calls `sessionOpen` | Dropped: dead | No caller |
| `MediaPlayerContainer` `mediaSessionPreviousTrack` / `mediaSessionNextTrack` | Never registered (previous / next track are mapped to the jumps); `nextChapter()` did not exist on `PlayerUi` | Dropped: dead. `PlayerUiHandle.nextChapter` is `goToNext` (next chapter, else next queue item) for Task 14 | Brief names the handle method |
| `PlayerUi.increasePlaybackRate` / `decreasePlaybackRate` | Precedence `a + b \|\| 0.1` (the `0.1` only applies when the sum is 0) | Ported as is | Legacy bug a user can see |
| `CastPlayer.play()` / `pause()` | Both call `playOrPause()`, so `play` while playing pauses | Ported as is | Legacy bug a user can see |
| `chromecast.js` `SESSION_RESUMED` | Emits `cast-session-active` without `setCasting(true)`, so a resumed session does not switch to the cast player | Ported as is | Legacy behaviour |
| `MediaPlayerContainer.lastChapterId` | Never reset, so a new end-of-chapter timer can fire on the first chapter change it sees | Ported as is | Legacy behaviour |
| `MediaPlayerContainer` end-of-chapter sleep timer (`legacy/client/components/app/MediaPlayerContainer.vue:246`) | `if (this.lastChapterId)` is a truthy test and chapter ids start at 0, so a timer set during the first chapter does not stop at its end, only at the next boundary | Fixed: `lastChapterId !== null`, so it stops at the end of chapter 0 (pinned by `MediaPlayerContainer.test.tsx`) | P4-R14: user-visible legacy bug |
| `PlaybackSpeedControl` click outside | `clickOutside` closes the menu even when it is closed and emits `change` whenever the rate differs from the one at mount or the last open, which is never updated on close: a rate changed with Shift+↑/↓ is saved to the user settings on the next click anywhere, and the settings `PATCH` repeats on every later click until the menu is reopened | Outside clicks still close and save a changed rate (ported). Fixed: the rate is saved once (first outside click or close); later clicks send nothing until it changes again (pinned by `PlaybackSpeedControl.test.tsx`) | P4-R14 (follow legacy), P4-R15 (no repeated request) |
| `PlayerUi` `user-settings` listener | A saved rate that differs goes to the parent; the shown rate is not updated | Ported as is | Legacy behaviour |
| `PlayerHandler.prepare` | A failed `POST /play` went on with `undefined` and threw a TypeError in the console | Stops after logging the error | Console-only exception |
| `LocalAudioPlayer.play` | `audio.play()` rejection (autoplay blocked, aborted load) was unhandled | Caught and logged | Console-only exception |
| `CastPlayer.destroy` | Left its `MEDIA_INFO_CHANGED` listener on the shared controller, so every replaced cast player kept sending state changes to the handler | Removes the listener | Leak; each switch local → cast → local added one more |
| `PlayerHandler.sendCloseSession` | `$axios.$post(url, null)`: no body | `api.post(url, undefined)`: no body (`null` would send the JSON text `null`, which body-parser's strict mode rejects) | Same request on the wire |
| `PlayerUi.checkUpdateChapterTrack` / `setUseChapterTrack` | Assigned to the `useChapterTrack` computed (Vue warning, no effect) | `useChapterTrack` is derived from the setting and the chapters; `checkUpdateChapterTrack` is a no-op | Same result |
| `PlayerTrackBar` widths and chapter ticks | Pixels from the measured track width (re-measured on resize) | Percentages of the track | Same rendering without measuring |
| `VolumeControl` wheel | Non-standard `mousewheel` with `wheelDeltaY > 0` = up (no event in Firefox) | Standard `wheel` with `deltaY < 0` = up | Same gesture where legacy worked |
| `AudioTrack.fullContentUrl` | Dev builds used `process.env.serverUrl` | Always `window.location.origin + base` | Dev goes through the Vite proxy (same origin) |
| Cast SDK loading | `login.vue` `setUser` when `serverSettings.chromecastEnabled` | `MediaPlayerContainer` (mounted after login) once per signed-in user, when `chromecastEnabled`; the script is added once | `stores/session` is frozen and notes the move here |
| Media URLs | `/public/session/<id>/track/<n>` and `/hls/…` | Same; no token in any media or cast URL | No credential-in-URL exception |

### Task 10

| Where | Legacy | Here | Why |
| ----- | ------ | ---- | --- |

### Task 11

| Where | Legacy | Here | Why |
| ----- | ------ | ---- | --- |

### Task 12

| Where | Legacy | Here | Why |
| ----- | ------ | ---- | --- |

### Task 13

| Where | Legacy | Here | Why |
| ----- | ------ | ---- | --- |

### Task 14

| Where | Legacy | Here | Why |
| ----- | ------ | ---- | --- |

### Task 15

| Where | Legacy | Here | Why |
| ----- | ------ | ---- | --- |

## Credential-in-URL exceptions (tokens otherwise go in headers or server-set cookies)

| Where                                                                 | Credential   | Why                                                                                       | Mitigation                                                                                                        |
| --------------------------------------------------------------------- | ------------ | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| OIDC callback (`/login?accessToken=…`)                                | Access token | The legacy server's OIDC redirect puts it there                                           | Stored, then removed from the address bar and history (`history.replaceState`) before anything else runs (Task 3) |
| Batch download (`/api/libraries/<id>/download?token=…&ids=…`, Appbar) | Access token | A plain link/iframe download cannot send a header; the legacy server reads `?token` there | Same as legacy; at most 40 items so the URL stays under 2000 characters (Task 3)                                  |
