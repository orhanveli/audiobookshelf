# Plan 4 — Player, e-readers, podcasts (Tasks 9–11)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

Index, Global Constraints, Review Focus and the **Area task template**: `docs/superpowers/plans/2026-12-08-plan-4-react-frontend.md`. Shared interfaces: `2026-12-08-plan-4-foundation.md` (Task 1) and `2026-12-08-plan-4-ui-kit-and-shell.md` (Tasks 2–3). All three tasks are wave B (parallel). "Legacy" paths are under `legacy/client/`, "Owns" paths under `client/src/`.

---

### Task 9: Player, Chromecast, media session

**Legacy:** `players/{PlayerHandler,LocalAudioPlayer,CastPlayer,castUtils,AudioTrack}.js`, `plugins/chromecast.js`, `components/app/MediaPlayerContainer.vue`, `components/player/{PlayerUi,PlayerTrackBar,PlayerPlaybackControls}.vue`, `components/controls/{PlaybackSpeedControl,VolumeControl}.vue`, `components/modals/{SleepTimerModal,ChaptersModal,PlayerSettingsModal,BookmarksModal}.vue`, `components/modals/bookmarks/BookmarkItem.vue`, `components/modals/player/{QueueItemsModal,QueueItemRow}.vue`, the cast launcher in `components/app/Appbar.vue` (read only: Task 3 ports it), `plugins/constants.js` hotkeys.

**Owns:** `client/src/players/{PlayerHandler,LocalAudioPlayer,CastPlayer,castUtils,AudioTrack}.ts`, `lib/chromecast.ts`, `components/app/MediaPlayerContainer.tsx` (stub), `components/player/{PlayerUi,PlayerTrackBar,PlayerPlaybackControls}.tsx`, `components/controls/{PlaybackSpeedControl,VolumeControl}.tsx`, `components/modals/{SleepTimerModal,ChaptersModal,PlayerSettingsModal,BookmarksModal}.tsx` (`BookmarksModal` is a stub; keep its frozen props), `components/modals/bookmarks/BookmarkItem.tsx`, `components/modals/player/{QueueItemsModal,QueueItemRow}.tsx`, `client/scripts/parity/routes/player.ts`.

**Interfaces:**
- Consumes: Task 1 (`usePlayerStore`, `bus` `'play-item' | 'pause-item' | 'play-queue-item' | 'playback-seek' | 'playback-time-update' | 'user-session-closed' | 'player-hotkey'`, `useUserSettings` `playbackRate`, `playbackRateIncrementDecrement`, `useChapterTrack`, `jumpForwardAmount`, `jumpBackwardAmount`, `api`, `apiUrl`, `getLibraryItemCoverSrc`, `toast`, `randomId`, `CHROMECAST_RECEIVER_ID`, `useSession().serverSettings.chromecastEnabled`), Task 3 (`useHotkeys`; `Appbar` already renders the not-HTTPS icon and `<google-cast-launcher>` when `usePlayerStore().chromecastInitialized` is true, so Task 9 only loads the SDK and calls `setChromecastInitialized(true)`, without editing `Appbar.tsx`).
- Produces (Task 14 uses it on the share page): `PlayerUi` with the legacy props (`loading`, `paused`, `chapters`, `currentChapter`, `bookmarks`, `sleepTimerSet`, `sleepTimerRemaining`, `sleepTimerType`, `isPodcast`, `hideBookmarks`, `hideSleepTimer`, `hasNextItemInQueue`) and callbacks (`onPlayPause`, `onJumpForward`, `onJumpBackward`, `onSetVolume`, `onSetPlaybackRate`, `onSeek`, `onNextItemInQueue`, `onClose`, `onShowBookmarks`, `onShowSleepTimer`, `onShowPlayerQueueItems`), and an imperative handle `PlayerUiHandle { setCurrentTime(t: number): void; setDuration(d: number): void; setBufferTime(t: number): void; setStreamReady(): void; prevChapter(): void; nextChapter(): void; checkUpdateChapterTrack(): void }`; `LocalAudioPlayer` and `AudioTrack` as classes. Legacy `PlayerUi.setChunksReady` and the track bar's chunk rendering are not ported: their only caller is the dead `MediaPlayerContainer` `streamProgress` (index "Dead code"); ledger row under `### Task 9`.
- `PlayerHandler` keeps its legacy method names and talks to a `PlayerHandlerHost` interface (`setCurrentTime`, `setDuration`, `setBufferTime`, `setPlaying`, `setLoading`, `setMediaSession`, `mediaFinished`, `showFailedProgressSyncs`) that `MediaPlayerContainer` implements, instead of reaching into a Vue component.

**Behaviour to keep (from the legacy source; tests pin each):**
- `POST /api/items/:id/play[/:episodeId]` body `{ deviceInfo: { clientName: 'Abs Web', deviceId }, supportedMimeTypes, mediaPlayer: 'chromecast' | 'html5', forceTranscode, forceDirectPlay: isCasting }`; `deviceId` from localStorage `absDeviceId`, created with `randomId()` when missing.
- HLS unless `playMethod === DIRECTPLAY (0)`; hls.js with legacy `startPosition` and `fragLoadPolicy` (8 retries incl. 404), native `src` when `Hls.isSupported()` is false; track URLs `/hls/…` as given or `${routerBasePath}/public/session/<sessionId>/track/<index>` (no token in any media URL).
- Sync: 1 s tick while playing; first `POST /api/session/:id/sync { timeListened, currentTime }` after 20 s listened, then every 10 s, skipped when `currentTime` moved < 1 s, timeout 9000 ms; seek while paused syncs; 4 consecutive failures → persistent `ToastProgressIsNotBeingSynced` and counter reset. Close: `POST /api/session/:id/close`, body only when > 20 s since last sync, timeout 6000 ms.
- `<audio>` error → `prepare(true)` (force transcode); `user-session-closed` → reset player and `setMediaPlaying(null)`; `playback-time-update` → `seek(t, false)`.
- Sleep timer (countdown and end-of-chapter, increment/decrement, not persisted), playback rate applied on every PLAYING state, volume in localStorage `volume`, jump choices 10/15/30/60/120/300 s, speed presets 0.5/1/1.2/1.5/2 with range 0.5–10, previous chapter restarts unless ≤ 3 s in, queue auto-advance with `queueAutoPlay`.
- Hotkeys: Space play/pause, ArrowRight/Left jump, ArrowUp/Down volume ±0.1, M mute, L chapters, Shift+ArrowUp/Down rate, Escape close.
- Media session: metadata (title, artist = `displayAuthor || authorName`, album = series, artwork cover via `getLibraryItemCoverSrc(item, apiUrl('/Logo.png') path under base, true)`, `chapterInfo`), handlers play/pause/stop/seekbackward/seekforward/seekto, previous/next track mapped to jump back/forward, `playbackState` updates.
- Cast: SDK `https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1` loaded only after login when `chromecastEnabled`; receiver `FD1F76C5`, `ORIGIN_SCOPED`; on session start send `{ covers }` on `urn:x-cast:com.audiobookshelf.cast` (first 40 of `/api/libraries/:id/items?limit=40&minified=1`); load request built by `castUtils` (absolute `contentId` = origin + base + `/public/session/…`, `AudiobookChapterMediaMetadata` / `MusicTrackMediaMetadata`, `QueueData`, container metadata, `autoplay`, `playbackRate`); switching local ↔ cast re-prepares at the current time; the not-HTTPS warning icon. `CastPlayer.play()`/`pause()` toggle like legacy (ledger row).

**Tests** (fake timers; MSW; a fake `HTMLMediaElement` and a fake `chrome.cast`/`cast.framework` namespace):
- `PlayerHandler.test.ts`: play body exact (including a stored and a missing `absDeviceId`); sync at 20 s then 30 s with the right body; no sync if position moved < 1 s; seek while paused syncs; 4 failed syncs → `showFailedProgressSyncs` once; close body rule; error → second play request with `forceTranscode: true`.
- `LocalAudioPlayer.test.ts`: direct play advances to the next track on `ended` and emits `finished` after the last; seek across tracks swaps `src`; `playableMimeTypes` from `canPlayType`.
- `castUtils.test.ts`: load request for a 2-track book with chapters and for a podcast episode matches the legacy objects (fields, order of queue items, start index and offset).
- `MediaPlayerContainer.test.tsx`: `bus 'play-item'` → `GET /api/items/:id?expanded=1` then play request; queue next on finish when auto-play is on; sleep timer countdown pauses at 0 and toasts; end-of-chapter pauses at the chapter change; hotkeys from the table; `user-session-closed` for the current session closes the player.
- `BookmarksModal.test.tsx`: create `POST /api/me/item/:id/bookmark { title, time }` with the formatted-date default title, blocked within 1 s of an existing one; rename `PATCH /api/me/item/:id/bookmark`; delete `DELETE /api/me/item/:id/bookmark/:time`; select seeks.
- `PlaybackSpeedControl.test.tsx`, `VolumeControl.test.tsx`: presets, step, range clamp, wheel, mute, localStorage `volume`.

**Parity routes:** player open on a book (desktop and mobile), chapters modal, sleep timer modal, speed menu, volume slider, bookmarks modal, queue modal, player settings modal; actor `user`. The real-hardware cast check is owner-run at cutover (spec §5.4); the task report lists the cast steps for the owner.

- [ ] Run the area template steps 1–8. Commit `feat(client): player, chromecast and media session`.

---

### Task 10: E-readers (epub, pdf, comic, mobi)

**Legacy:** `components/readers/{Reader,EpubReader,PdfReader,ComicReader,MobiReader}.vue`, `assets/ebooks/{mobi.js,htmlParser.js,basic.js}`, `static/libarchive/*`.

**Owns:** `components/readers/Reader.tsx` (stub), `components/readers/{EpubReader,PdfReader,ComicReader,MobiReader}.tsx`, `client/src/vendor/ebooks/{mobi.js,htmlParser.js,basic.js}` (copied with `cp`, byte-identical, no added header; Task 1's `.prettierignore` covers `src/vendor/`; `basic.js` is the default CSS `MobiReader.vue:14` imports), `client/src/vendor/ebooks/{mobi,htmlParser,basic}.d.ts` (types for the three default exports), `lib/ebook-locations.ts`, `client/scripts/parity/routes/reader.ts`.

**Interfaces:** Consumes Task 1 (`useUiStore().reader`, `closeReader`, `apiFetch` with `responseType: 'arraybuffer' | 'blob'`, `refreshAccessToken`, `useSession` media progress, `usePlayerStore().streamLibraryItem` for the 164 px offset, `bus 'reader-hotkey'`), Task 2 (`Modal`-free full-screen shell like legacy). Produces nothing shared.

**Behaviour to keep:** format from `media.ebookFile.ebookFormat` or the supplementary file's extension (epub → Epub, mobi/azw3 → Mobi, pdf → Pdf, cbz/cbr → Comic); file from `GET /api/items/:id/ebook[/:fileIno]` with the Bearer header (never `?token=`); epub through epubjs with a custom `requestMethod` that uses `apiFetch` (so the refresh queue applies), paginated, `allowScriptedContent` from the library setting, progress `PATCH /api/me/progress/:id { ebookLocation: <start cfi>, ebookProgress: <end percentage> }` on `relocated`, resume only when the saved location starts with `epubcfi`, locations cached in localStorage `ebookLocations-<itemId>` with the legacy 3 MB LRU cap; settings (theme, font, fontScale, lineSpacing, textStroke, spread) in localStorage `ereaderSettings`; pdf through `react-pdf` with `httpHeaders: { Authorization }` and a rebuild after `refreshAccessToken()` on 401, progress `{ ebookLocation: page, ebookProgress: (page - 1) / numPages }`; comic through libarchive.js with `workerUrl = routerBasePath + '/libarchive/worker-bundle.js'` (legacy omitted the base path; ledger row), images sorted by the last number in the filename, ComicInfo metadata, progress skipped when the page is unchanged; mobi through the vendored parser into an iframe, no progress (as legacy); `keepProgress: false` (supplementary files) never writes progress; table of contents with search (epub), swipe (> 60 px in < 1 s), ArrowLeft/ArrowRight/Escape.

**Tests:** format selection per file; epub `relocated` → progress PATCH body; resume rule; `ebook-locations.test.ts` LRU evicts oldest past 3 MB; pdf next page → PATCH body; pdf 401 → one refresh and a rebuilt source; comic image ordering on `['p10.jpg','p2.jpg','p1.jpg']`; `keepProgress: false` → no PATCH; Escape closes; swipe left → next page.

**Parity routes:** reader open on the fixture epub (dark, sepia, light themes; settings panel; TOC open), with the player open (height offset); the fixture has no pdf/cbz, so the task adds tiny `contract/fixtures`-independent sample files under `client/scripts/parity/assets/` and uploads them into a scratch library during the run; actor `user`.

- [ ] Run the area template steps 1–8. Commit `feat(client): epub, pdf, comic and mobi readers`.

---

### Task 11: Podcasts (pages, episode modals, download queue)

**Legacy:** `pages/library/_library/podcast/{latest,search,download-queue}.vue`, `components/tables/podcast/DownloadQueueTable.vue`, `components/modals/podcast/{NewModal,OpmlFeedsModal,EditEpisode,ViewEpisode,RemoveEpisode,EpisodeFeed}.vue`, `components/modals/podcast/tabs/{EpisodeDetails,EpisodeMatch}.vue`, `components/widgets/{PodcastTypeIndicator,AlreadyInLibraryIndicator}.vue`.

**Owns:** `pages/library/$library/podcast/{latest,search,download-queue}.tsx` (and their route files: legacy redirects in `beforeLoad`), `components/tables/podcast/DownloadQueueTable.tsx`, `components/modals/podcast/*.tsx` (`EditEpisode`, `ViewEpisode`, `EpisodeFeed`, `RemoveEpisode` are stubs; keep the frozen props of `EpisodeFeed` and `RemoveEpisode`), `components/modals/podcast/tabs/*.tsx`, the two widgets (`PodcastTypeIndicator` is a stub; keep its frozen props), `api/podcasts.ts`, `client/scripts/parity/routes/podcasts.ts`.

**Interfaces:** Consumes Task 1 (`useUiStore().modals.{editEpisode,viewEpisode}`, `episodeTableEpisodeIds`, `bus 'play-item' | 'pause-item'`, `isMediaStreaming`, `podcastSearchRegionOptions`, `useSocketEvent`), Task 2 (`FileInput`, `RichTextEditor`), Task 1 (`useLibraryItem`), Task 3 stub `BookShelfToolbar` (Task 4) on the three pages. Produces nothing shared beyond the stubs: `PodcastTypeIndicator` and `podcast/RemoveEpisode`, which Task 5's `LazyEpisodeRow`/`LazyEpisodesTable` use, keep their legacy props.

**Tests:**
- Latest: `GET /api/libraries/:id/recent-episodes?limit=50&page=<n>` with paging; play/pause via the bus; mark finished `PATCH /api/me/progress/:itemId/:episodeId`.
- Search: term → `GET /api/search/podcast?<params as legacy>`, a URL term → `POST /api/podcasts/feed`; results flag titles from `GET /api/libraries/:id/podcast-titles`; OPML upload → `POST /api/podcasts/opml/parse`; OPML create → `POST /api/podcasts/opml/create`; New podcast modal → `POST /api/podcasts` with the legacy body (folder, path built with `sanitizeFilename`, auto-download fields).
- Download queue: `GET /api/libraries/:id/episode-downloads`; socket `episode_download_queued`/`_started`/`_finished` (names as in the legacy page) update the list.
- EpisodeFeed: select episodes → `POST /api/podcasts/:id/download-episodes` with the legacy body; already-downloaded episodes disabled.
- EditEpisode: save `PATCH /api/podcasts/:id/episode/:episodeId`; prev/next via `episodeTableEpisodeIds`; match tab `GET /api/podcasts/:id/search-episode?title=`.
- RemoveEpisode: `DELETE /api/podcasts/:id/episode/:episodeId[?hard=1]` per the legacy query string.

**Parity routes:** latest, search (results and empty), download queue (empty and with a queued item), new-podcast modal, OPML modal, episode feed modal, edit episode (both tabs), view episode, remove episode; actor `root`. The fixture server has no internet in CI, so `prepare` intercepts the browser's `/api/search/podcast` and `/api/podcasts/feed` responses with Playwright `page.route` and returns the same fixed JSON in both apps.

- [ ] Run the area template steps 1–8. Commit `feat(client): podcast pages and episode modals`.
