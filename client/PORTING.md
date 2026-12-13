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
| `components/app/SideRail.tsx` Playlists link on a fresh deep link | `numUserPlaylists` comes from `libraries/fetch`, which pages like `/collection/:id` skip when the library is already current, so on a fresh deep link the count stays 0 and Playlists is hidden until a library navigation | Shown: `useLibrary(currentLibraryId)` fetches the library, so the count is the server's | Coordinator ruling P4-R34: legacy hid it only through how its store happened to be filled; parity `collection-user-desktop` (0.06%) accepted |

### Task 4

| Where | Legacy | Here | Why |
| --- | --- | --- | --- |
| `components/modals/BatchQuickMatchModel.tsx` providers | Reads an undefined `isPodcast`, so the book providers are always listed | Kept | Legacy bug kept |
| `components/cards/LazyPlaylistCard.tsx` placard | Placard width is `Math.min(200, width)` with `width` unset: `NaN`, so Vue dropped the style | Kept: no width on the placard | Legacy bug kept (look parity) |
| `components/cards/LazySeriesCard.tsx` `labelFontSize` | Reads the `width` prop (unset on the bookshelf), so always 0.9 there | Kept | Legacy bug kept (look parity) |
| `components/cards/GroupCard.tsx` | Passes `type` to `GroupCover`, which never reads it | Not passed | Dead prop |
| `components/app/LazyBookshelf.tsx` square covers | `user-settings` compares the cover size setting to the card's pixel width, so square covers rebuild on any settings change | Kept | Legacy behaviour kept |
| `components/app/LazyBookshelf.tsx` `currFirstEntityIndex` / `currLastEntityIndex` | Not reset by `resetEntities`: after a reset while scrolled down, cards in view stay skeletons until a scroll changes the visible range | Kept | Legacy bug kept |
| `components/app/LazyBookshelf.tsx` shift-click ranges | The range covers every card created since the last reset or rebuild (`entityComponentRefs`: scrolled-away cards keep their ref), not cards never scrolled into view ("Invalid entity index") | Same: `created` index set, cleared by `resetEntities` and `rebuild` | Legacy behaviour kept |
| `components/app/LazyBookshelf.tsx` shift-click over an unloaded index | Reads `thisEntity.collapsedSeries` of an unloaded index and throws, which ends the range loop (and skips the selection-mode update) | Skips that index and goes on | A thrown TypeError is not behaviour to keep |
| `components/app/BookShelfCategorized.tsx` shift-click ranges | Home: indexes `shelves[shelfIndex]` with the index among the supported shelves (they differ when a `tags` shelf comes first). Search shelves have no `shelfStartIndex` | Kept | Legacy bugs kept |
| `components/app/LazyBookshelf.tsx` `share_open` / `share_closed` | Updates a card created since the last reset or rebuild (it keeps the share when it scrolls back); an entity whose card was never created keeps the old share | Same (`created` index set) | Legacy behaviour kept |
| `components/widgets/CoverSizeWidget.tsx` | An unknown stored size gives index -1: no number shown until the next step | Kept | Legacy bug kept |
| `components/controls/LibraryFilterSelect.tsx` `aria-haspopup` | `menu` on the items without a sublist, `''` on those with one (inverted) | Same values (`''` rendered as an empty attribute) | Legacy bug kept (DOM parity) |
| `pages/library/$library/series/$id.tsx` `series_updated` | Replaces the series with the socket payload, which has no `progress` or `rssFeed` | Kept | Legacy bug kept |
| Appbar and toolbar `bookshelf-total-entities` listeners; `LazyBookshelf` `updated()` width check | Event bus total; a window-width check after every re-render | Replaced: the toolbar reads the total from `useBookshelfTotal` (`api/bookshelf.ts`); the `resize` listener rebuilds | The bus is gone; one resize path |
| `ItemSlider` / `BookShelfRow` selection bus listeners (`ItemSlider.vue:197-198`, `BookShelfRow.vue:177-178`) | Live listeners that pushed selection mode and selected state into each card | Replaced: cards read the selection from `stores/ui` | Store-driven selection; same visible result |
| `components/app/BookShelfToolbar.tsx` OPML export (`/api/libraries/<id>/opml?token=…`) | Plain-link download with the access token in the URL | Same as legacy | Credential-in-URL exception (P4-R18): a plain link cannot send a header; the legacy server reads `?token` there |
| `routes/_authed/library/$library/stats.tsx` non-admin redirect | `asyncData` redirects a non-admin to `/` without fetching the library or switching to it | `beforeLoad` runs after the library layout's `ensureLibrary`, which fetches the library and makes it current first; an unknown library goes to `/oops` before the non-admin redirect | Route order in the shared layout (frozen) |
| `components/app/BookShelfToolbar.tsx` "Remove All N Books" (issues) | Shown when the filter setting and `$route.query.filter` are both `issues`; `$route` ignores the bookshelf's raw `replaceState`, so choosing Issues in the filter select shows the button only after a router navigation to `?filter=issues` | The router follows `replaceState` (`@tanstack/history`), so the button shows as soon as Issues is chosen | The router cannot ignore the bookshelf's URL update; the button acts on the shown filter either way |

### Task 5

| Where | Legacy | Here | Why |
| --- | --- | --- | --- |
| Item download (`/api/items/<id>/download?token=…`, item page) and file downloads (`/api/items/<id>/file/<ino>/download?token=…`, tracks, library and ebook file tables) | Access token in the query | Same | Credential-in-URL exception: a plain link download cannot send a header and the legacy server reads `?token` there (in the Credential-in-URL exceptions table) |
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
| --- | --- | --- | --- |
| `modals/item/tabs/Cover.tsx` local images | `<img src="/api/items/:id/file/:ino?token=…">`: the access token in the image URL | Loaded with `fetch` + `Authorization` header into an object URL (`useAuthedObjectUrl` in `api/item-edit.ts`), only while the local images are shown, revoked on change and unmount | P4-R18: no credential in URLs |
| `modals/item/tabs/Cover.tsx` upload preview | `URL.createObjectURL(file)` never revoked | Revoked when replaced or on unmount | Leak only; nothing visible changes |
| `widgets/BookDetailsEdit.tsx`, `PodcastDetailsEdit.tsx`, `modals/EditSeriesInputInnerModal.tsx` `forceBlur` / `blur()` | `$refs.*.forceBlur()` committed text typed in a chip input but not entered; `newSeriesSelect.blur()` committed the typed series name | Read from the DOM inputs (`input.abs-multi-select-input`, the name input) by `lib/item-edit.ts` helpers, then the inputs are blurred | Frozen MultiSelect, MultiSelectQueryInput and InputDropdown expose no handles (a handle would replace this; see the Task 6 report) |
| `modals/EditSeriesInputInnerModal.tsx` submit | `selectedSeries.sequence.includes(' ')` throws when the sequence is `undefined` and differs from the original | Treated as `''` | Console-only exception, fixed by not throwing |
| `modals/item/tabs/Details.tsx` re-scan failed | `$getString('ToastRescanFailed', [this.title])`; `title` is not defined in Details.vue, so the toast reads `Re-Scan Failed for {0}` | Kept | Legacy bug a user can see, ported as is |
| `modals/item/tabs/Episodes.tsx` table | Headers `$strings.LabelEpisodeDuration` and `$strings.LabelEpisodeSize` do not exist in the strings files: two empty header cells | Kept (empty cells) | Legacy bug a user can see, ported as is |
| `modals/item/EditModal.tsx` arrows | The back arrow is labelled `ButtonNext` ("Next"), the forward arrow `ButtonPrevious` | Kept | Legacy bug (screen readers), ported as is |
| `modals/item/EditModal.tsx` tab check on open | `availableTabs` on open used the previously shown `libraryItem` (`null` on the first open) | Uses the opened item | No legacy caller opens on a media-specific tab (callers: details, cover, files, match), so nothing visible changes |
| `api/item-edit.ts` `matchSearchQuery` | `provider` and `id` went into the query string unencoded | `encodeURIComponent` on every value | Same bytes for server ids and provider values; user-chosen values never reach a URL raw |
| `modals/item/tabs/Match.tsx` `seriesItems`; `Cover.tsx` `getSearchQuery`; `Files.tsx` `tracks`, `showDownload`, `isMissing` (passed as `:is-missing` to `LibraryFilesTable`, which declares no such prop); `Tools.tsx` `chapters`, `encodeTask`, `isEncodeTaskRunning`; `Episodes.tsx` `autoDownloadEpisodes`; `Details.tsx` `resettingProgress`, `isMissing`, `mediaMetadata` | Never read by a template or a method that runs | Dropped: dead |  |

### Task 7

| Where | Legacy | Here | Why |
| --- | --- | --- | --- |
| `pages/audiobook/$id/chapters.tsx` chapter preview | Played `track.contentUrl?token=<access token>` in its own `<audio>` element (`#chapter-audio`), moving to the next track on `ended`; no session | Same own `<audio>`, fed from a preview session: `POST /api/items/:id/play` with `forceDirectPlay: true` and a separate device id (localStorage `absPreviewDeviceId`, next to `absDeviceId`), `src` = `/public/session/:sid/track/:index` (no token), never synced, closed with a bodiless `POST /api/session/:sid/close` on stop, adjust-start, last track ended and leaving the page. The main player, its session and queue are untouched. The elapsed counter runs from the first `play` (legacy restarted it at each track change, so adjust-start after a track boundary added too little) | P4-R18 (no credential in a media URL), P4-R27 (a bodiless close saves no progress, session or stats: the server's `saveSession` skips a session with no listening time). Not visible in the page; the server registers one extra device per browser and admins see the preview as a live stream while it plays |
| `pages/audiobook/$id/chapters.tsx` chapter preview, stop while loading | `destroyAudioEl` paused and detached `#chapter-audio` but left its `src` loading; the `loadeddata` listener then seeked and called `play()` on the detached element, so audio played with no control to stop it (stop paths: another chapter's play, the elapsed-time click, leaving the page) | The `loadeddata`, `play` and `ended` listeners return unless their element is still the preview's current one, so a stopped or replaced preview never plays; stopping also removes the element's `src` and calls `load()`, so the browser stops downloading the track | Legacy race, fixed (P4-R29) |
| `pages/audiobook/$id/chapters.tsx` chapter preview, track boundaries | Each `playTrackAtTime` added another `loadeddata`/`play`/`ended` listener set to the reused element; at the end of the second track two `ended` handlers ran, the second skipping the next track (books with 3+ tracks never played track 3 in a preview) | Listeners are attached once per element, so the preview plays every track in order | Legacy bug a user can hear, fixed |
| `pages/audiobook/$id/chapters.tsx` `applyChapterData` | A locked chapter takes a slot, so "Apply Chapters" stops after max(current, lookup) chapters and drops the remaining lookup chapters | Same as legacy | Legacy bug a user can see, ported as is |
| `pages/audiobook/$id/chapters.tsx` | `asyncData` `previousRoute`; `toggleRemoveBranding` on `ui-checkbox` `@click` (the component emits no `click`) | Not ported | Dead: never read / never fires |
| `pages/audiobook/$id/manage.tsx` | Read-only encoding inputs with `@input` localStorage writers and `$refs.*.blur()`; `init`'s `else selectedToolUpdated()` (m4b is always available) | Not ported | Dead: read-only inputs never emit `input`; the branch is unreachable |
| `pages/audiobook/$id/chapters.tsx` lookup Region dropdown | `class="w-20 max-w-20"` was added to `ui-dropdown`'s own `w-full`; `w-full` won, so the Region box could shrink below its content on a narrow modal | `className="w-full max-w-20"` (the classes that applied): `cn()`'s tailwind-merge would drop `w-full` for `w-20` and make the lookup row 10 px too wide on mobile | Same look (parity 0.00%) |
| `pages/audiobook/$id/edit.tsx` | Unused computed `title`, `author`, `tracks`, `audioFiles`, `mediaMetadata`; `includeToggled`'s padding loop for `new_index >= files.length` | Not ported | Dead: never read; the new index is at most the number of excluded files |

### Task 8

| Where | Legacy | Here | Why |
| --- | --- | --- | --- |
| `pages/collection/$id.tsx` delete failure toast | `$strings.ToastCollectionRemoveFailed` is not a string key, so the error toast has no text | `toast.error('')` | Legacy bug kept (empty error toast) |
| `pages/author/$id.tsx` author image | Passes `rounded-sm="0"`, which is not the `rounded` prop, so `AuthorImage` keeps its default `rounded-lg` corners | `AuthorImage` with the default `lg` | Legacy bug kept (look parity) |
| `pages/author/_id.vue` `mounted` `if (!this.author) $router.replace('/')` | `asyncData` already redirected when the author failed to load, so never true | Dropped: dead |  |
| `modals/collections/EditModal.vue` cover image view (`showImageUploader`), `modals/playlists/EditModal.vue` `showImageUploader` | Never set to true: the "Collection Cover Image" view could not be shown | Dropped: dead |  |
| `tables/collection/BookTableRow.vue`, `tables/playlist/ItemTableRow.vue` `processingRemove`; `pages/collection/_id.vue` `userCanUpdate`; `modals/collections/AddCreateModal.vue`, `modals/playlists/AddCreateModal.vue` `$refs.container` | Set or defined but never read | Dropped: dead |  |
| `tables/CollectionBooksTable.vue`, `tables/PlaylistItemsTable.vue`, the add-to modals' lists | `<transition-group>` enter/leave slide and fade of rows | Not ported; the rows keep the legacy `transition: all 0.4s` (`collection-book-item`, `playlist-item-item`) and `list-complete-item` classes | React has no transition-group; the parity run turns transitions off |
| `modals/authors/EditModal.tsx` re-init | Watches the `selectedAuthor` reference: reopening for the same author object keeps unsaved edits and the image URL | Same: re-initialised only when a different author object is opened | Legacy behaviour kept |
| `tables/playlist/ItemTableRow.tsx` episode play | Queue item `duration` from `libraryItem.media.duration`, which podcasts do not have, so `null` | Same | Legacy bug kept |
| `pages/collection/$id.tsx`, `pages/playlist/$id.tsx` page data | Read from `libraries.collections` / `userPlaylists`, which the page's `asyncData` filled (`addUpdateUserPlaylist` also bumped `numUserPlaylists` when the list was not loaded) | Read from the route's own query (`['collections', id]`, `['playlists', id]`), kept current by the page's `collection_updated` / `playlist_updated` listeners with the layout's filters; the library lists stay unloaded until the add-to modals load them, and the page visit does not change `numUserPlaylists` | A one-item list would look complete to the modals and the frozen socket handlers (Task 3 note); the count only decides whether the Playlists link shows, and a user on their own playlist already has one |
| `modals/playlists/AddCreateModal.tsx` load | `setUserPlaylists` sets `numUserPlaylists` to the loaded list's length | Same: writes `numUserPlaylists` in `qk.library(id)` | Legacy behaviour kept |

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
| --- | --- | --- | --- |
| `modals/podcast/EpisodeFeed.tsx` `getCleanEpisodeUrl` | Keeps only an `id` query parameter but appends it to the whole URL, query included (`a.mp3?id=7&ts=1` → `a.mp3?id=7&ts=1?id=7`), so a feed whose timestamp changes is not matched to its downloaded episode by URL (guid matching still works) | Ported as is | Legacy bug a user can see |
| `modals/podcast/EpisodeFeed.tsx` row checkbox | The checkbox's click also reached the row's toggle | The checkbox stops its click, so one click toggles once (row click unchanged) | Same visible result: one click selects |
| `pages/library/$library/podcast/latest.tsx` play queue | `playClick` skips `episode.isFinished`, a field recent episodes do not have, so finished episodes are queued too | Ported as is | Legacy bug a user can see |
| `pages/library/$library/podcast/latest.tsx` load failure | Read `episodes` of `null` after the error toast and threw | Shows the toast and the empty list | Console-only exception |
| `pages/library/$library/podcast/latest.tsx` divider | `index !== recentEpisodes.length` is always true, so the last episode also gets a divider | Ported as is | Legacy look |
| `pages/library/$library/podcast/search.tsx` already-in-library | Compares the stored `itunesId` (string) with the iTunes `id` (number) using `===`, so only the lower-cased title matches | Ported as is | Legacy behaviour a user can see |
| `pages/library/$library/podcast/search.tsx` podcast titles failure | `.catch(() => [])` then read `[].podcasts.map`, which threw before `processing = false`: the page stayed under the loading overlay with the input and buttons disabled until reload | Fixed: logs the error, nothing is flagged as in the library, the page stays usable (`processing` follows the titles request) | Legacy bug a user can see; fixed (P4-R28) |
| `modals/podcast/ViewEpisode.tsx` `parseDescription` | A `<a href="#h:mm">` whose text has no time threw (`null[0]`) and broke the modal | That link is not turned into a time marker | Uncaught exception |
| `pages/library/$library/podcast/download-queue.tsx` running download | Shows `episode.subtitle`, which a download never has | Empty paragraph kept for the layout | Same rendering |
| `tables/podcast/DownloadQueueTable.tsx` | `libraryItemId` prop declared, never used | Not ported | Dead |
| Episode show notes (`latest.tsx`, `ViewEpisode.tsx`) | `v-html` of `subtitle \|\| description` / parsed description | `dangerouslySetInnerHTML`, same strings; not `sanitizeHtml` (P4-R12). The server sanitizes these fields when it stores them (`htmlSanitizer` in `podcastUtils` and `PodcastController` episode updates) | Parity; P4-R12 |
| `pages/library/$library/podcast/latest.tsx` paging | Brief says latest loads "with paging"; legacy `loadRecentEpisodes()` is only called without arguments, so it always loads `page=0` and has no paging UI | Same as legacy: `useRecentEpisodes(libraryId)` loads page 0 only | Legacy overrules the plan |
| Podcast pages credentials | — | No token in any URL: covers use `lib/covers.ts`, search/feed/OPML go through `api` (header auth) | No credential-in-URL exception |

### Task 12

| Where                                   | Legacy                                                                                                        | Here                                                                                            | Why                                                                                    |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `LibraryItem` match all                 | `catch (error)` branch read an undefined `err` and threw                                                      | Reads `error`                                                                                   | Bug fix: the failure toast now shows                                                   |
| `LibraryItem` menu                      | `force-rescan` handled but no menu item                                                                       | Not ported                                                                                      | Dead code in legacy                                                                    |
| `ApiKeyModal`, `AccountModal`           | Both reuse the element id `user-enabled-toggle`                                                               | Kept                                                                                            | Never open together; harmless                                                          |
| Name, username, email, expiry inputs    | `v-model.trim` on the component: model trimmed, input untouched                                               | Trimmed when the form is submitted; no `trimWhitespace` on the input                            | Same payload and same display                                                          |
| User page                               | Shows `user.token` as "Legacy API Token" with an HTML warning string                                          | Kept; the i18n string goes through `dangerouslySetInnerHTML` like `v-html` (no user data in it) | Parity                                                                                 |
| Config pages                            | `asyncData` redirects non-admins to `/`                                                                       | Same `beforeLoad` on each route                                                                 | Unreachable: the parent `/config` route already sends non-admins to `/config/stats`    |
| Settings help icons                     | `ui-tooltip aria-hidden`                                                                                      | Tooltip without `aria-hidden`                                                                   | Tooltip has no such prop; the row's `role=article` label is kept                       |
| User detail routes                      | `asyncData` redirects to `/config/users` when `GET /api/users/:id` fails                                      | Route loader does the same redirect                                                             | Plain `asyncData`-to-loader mapping                                                    |
| Library order list                      | `vuedraggable`                                                                                                | dnd-kit (`SortableRows`), `draggable.css` bits ported under `tables/library/`                   | P4-R6                                                                                  |
| Scanner tab, reset to default           | `initSources` shares object references, so a switched-off source comes back excluded after "Reset to default" | `initSources` copies the sources; reset restores the default include flags                      | Bug fix: reset really restores the default                                             |
| Scanner tab, excluded rows              | `vuedraggable` `draggable=".item"`: excluded rows are not dragged and not drop targets                        | `SortableRows` `isDraggable` disables both dragging and dropping for them                       | Parity                                                                                 |
| `LazyFolderChooser` request             | `?path=${path}&level=${level}` unencoded, so `+`, `&`, `#` in a path broke                                    | Path goes through `searchParams` (space as `+`, `+` as `%2B`)                                   | Improvement; different bytes on the wire, same endpoint. Hono's `+` handling is Plan 2 |
| Permission toggle "Can Access All Tags" | No element id                                                                                                 | `id="access-all-tags-permissions-toggle"`                                                       | Accessible name for the switch; no visual change                                       |
| API key secret                          | Shown once in `ApiKeyCreatedModal`, no visible label                                                          | Same; screen-reader-only label                                                                  | Not stored in the list cache, never logged or put in a URL                             |

### Task 13

| Where | Legacy | Here | Why |
| --- | --- | --- | --- |
| Backup download | `$downloadFile` link to `/api/backups/:id/download?token=<access token>` | Same link with `?token=` (`backupDownloadUrl`) | Credential-in-URL exception: a plain link download cannot send the `Authorization` header |
| Backup restore | `location.replace('/config/backups?backup=1')` without the base path (server rewrite) | `location.replace(<base>/config/backups?backup=1)` | Base path rule (no unprefixed URLs) |
| Genres and tags pages | Two near-identical files | One `ManageValues` component with the kind as a prop | Same markup and calls; the only differences are the strings and the endpoint |
| RSS feeds close | Sets undefined `processing` and `show` | Not ported | Dead assignments with no visible effect |
| Notification modal | `console.log` of the create/update payload | Not logged | Payload holds Apprise URLs, which can carry service tokens |
| Notification test failure toast | `` `Failed: ${errorMsg}` \|\| fallback ``: the fallback never shows | Same text, `Failed: <server text>` | Visible legacy behaviour ported as is |
| Notification card | `rapidFireTestEvents` (button commented out) and `deleting` flag never read | Not ported | Dead code |
| OpenID auto-populate | `/auth/openid/config?issuer=${issuerUrl}` unencoded | Issuer goes through `searchParams` | Improvement: an issuer URL with `&` or `#` no longer breaks the query; same endpoint |
| Authentication match-by dropdown | "Do not match" option value `null` | `''` in the dropdown, sent as `null` | The dropdown keys on strings; same payload |
| Authentication checkboxes | No accessible name (text in a sibling `<p>`) | `aria-label` with the same text | Accessible name only; no visual change |
| Log page socket wait | Polls `$root.socket` every 250 ms, gives up after 10 tries | Waits for the socket from `useSocket()` | The socket provider is mounted with the authenticated layout |
| Log level "Trace" option | Listed when `NODE_ENV !== 'production'` | Listed when `!import.meta.env.PROD` | Same rule in Vite terms |
| Year in review, finished covers | `bookCovers = finishedBooksWithCovers; bookCovers.push(...booksWithCovers)` mutates the finished list, so "Books finished this year" shows any listened book's cover | Same result (every loaded cover counts) | Visible legacy behaviour ported as is |
| Stats page, failed `GET /api/me/listening-stats` | Sets `[]`; `Object.values([].days)` then throws in render | No stats (`null`): zeros, no heatmap | Uncaught exception fixed by not throwing |
| Heatmap tooltip | Element appended to `body`, never removed | Removed when the heatmap unmounts | Leak only; no visual change |
| Year in review canvases | Three components with the drawing helpers copied in each | Helpers in `lib/year-in-review.ts`, load/draw cycle in `stats/use-year-canvas.ts` | Same drawing calls and sizes |
| Backup restore, reload timing | Brief: wait for the `backup_applied` socket event, then reload | Legacy `BackupsTable.vue` calls `location.replace` as soon as `GET /api/backups/:id/apply` resolves; no socket wait. Port follows legacy | Legacy wins over the brief (Global Constraints) |

### Task 14

| Where | Legacy | Here | Why |
| ----- | ------ | ---- | --- |

### Task 15

| Where | Legacy | Here | Why |
| ----- | ------ | ---- | --- |

## Credential-in-URL exceptions (tokens otherwise go in headers or server-set cookies)

| Where                                                                                                 | Credential   | Why                                                                                       | Mitigation                                                                                                        |
| ----------------------------------------------------------------------------------------------------- | ------------ | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| OIDC callback (`/login?accessToken=…`)                                                                | Access token | The legacy server's OIDC redirect puts it there                                           | Stored, then removed from the address bar and history (`history.replaceState`) before anything else runs (Task 3) |
| Batch download (`/api/libraries/<id>/download?token=…&ids=…`, Appbar)                                 | Access token | A plain link/iframe download cannot send a header; the legacy server reads `?token` there | Same as legacy; at most 40 items so the URL stays under 2000 characters (Task 3)                                  |
| OPML export (`/api/libraries/<id>/opml?token=…`, BookShelfToolbar)                                    | Access token | A plain link download cannot send a header; the legacy server reads `?token` there        | Same as legacy; shown only to users with download permission (Task 4 row)                                         |
| Item download (`/api/items/<id>/download?token=…`, item page)                                         | Access token | A plain link download cannot send a header; the legacy server reads `?token` there        | Same as legacy; shown only to users with download permission (Task 5 row)                                         |
| File downloads (`/api/items/<id>/file/<ino>/download?token=…`, tracks, library and ebook file tables) | Access token | A plain link download cannot send a header; the legacy server reads `?token` there        | Same as legacy; shown only to users with download permission (Task 5 row)                                         |
