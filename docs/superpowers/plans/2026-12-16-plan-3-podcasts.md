# Plan 3 · Podcasts area PD1–PD5 (`PodcastDownloadPort`)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> Part of Plan 3. Read the index first: `docs/superpowers/plans/2026-12-16-plan-3-realtime-background.md` (Global Constraints, Review Focus, rulings, area table, merges, shared files), then the Interfaces blocks of `2026-12-16-plan-3-shared.md` (SH1 `PortContext`, `TaskPort`, P3-R1 members; SH3 `FfmpegRunner`, `probe`; SH4 `BackgroundServices`, `createPorts`). One worker runs PD1–PD5 on `modernize/p3-podcasts`, branched from `feat/modernize-stack` after SH merged. Each task ends with `cd server && bun test` → pass, `bunx tsc --noEmit -p server` and `-p contract` → clean, `bun contract/src/run.ts --case podcasts` and `--case sockets: podcasts` → no diffs, then its commit.

**Goal:** Legacy `PodcastManager`'s download half runs on the Bun server: episode downloads (ffmpeg with tags, untagged retry), the queue and its socket events, adding the downloaded episode (with `maxEpisodesToKeep`), the cron's `runEpisodeCheck`, and the OPML import, all behind `PodcastDownloadPort`.

**Architecture:** One service, `PodcastDownloadService` (`server/src/podcasts/download-service.ts`), implements `PodcastDownloadPort` and `BackgroundService` (stop slot `downloads`). It is built in `ports/real.ts` with the `PortContext` and reaches tasks, sockets, the watcher, notifications, cron and the scanner only through `ctx.ports()`, and Plan 2's podcast services through `ctx.deps().areas.podcasts` / `.items`, at call time. The network and ffmpeg half lives in `server/src/podcasts/download-episode.ts`; the per-download state object in `episode-download.ts`; the OPML import in `opml-import.ts`. Plan 2 already ported the feed half of `podcastUtils.js` (`lib/podcast-feed.ts`: `getPodcastFeed`, `findMatchingEpisodesInFeed`), `findEpisode`, the OPML parser/generator (`lib/opml.ts`) and `checkPodcastForNewEpisodes` / `checkAndDownloadNewEpisodes` (`services/podcasts/check-new.ts`): nothing of `podcastUtils.js` is left for Plan 3.

**Tech Stack:** as the index. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-07-stack-modernization-design.md` §5.2 (Realtime and Background work), §5.6 (socket contract). Legacy: `legacy/server/managers/PodcastManager.js`, `legacy/server/objects/PodcastEpisodeDownload.js`, `legacy/server/utils/ffmpegHelpers.js:107-232` (`downloadPodcastEpisode`), `legacy/server/utils/fileUtils.js:309-354` (`downloadFile`), `legacy/server/models/PodcastEpisode.js:61-92` (`createFromRssPodcastEpisode`), `legacy/server/models/Podcast.js:378-385` (`getLatestEpisodePublishedAt`), `legacy/server/Server.js:119` (`MAX_FAILED_EPISODE_CHECKS`).

## Area constraints (on top of the index's Global Constraints)

- Carried and bound here: P2-R40 (every episode download fetch passes `stopOnProtocolChange: true`, no http→https retry; **reversed 2026-12-23, upstream #5230:** episode, cover and author image downloads follow such redirects, every hop's address checked, so every mention of P2-R40, `stopOnProtocolChange` and the protocol text for `safeFetchOk` below is out of date); A6.3 ruling (a) (`runEpisodeCheck` calls `deps.areas.podcasts.checkNew.checkPodcastForNewEpisodes(item, dateToCheckForEpisodesAfter, item.media.maxNewEpisodesToDownload)`); A6.3 ruling (b) and the roadmap's queue-wide check (`clearDownloadQueue` returns when the whole queue is empty, emits `episode_download_queue_cleared` with the item id only when given an id); pending cases `podcasts: opml create as admin`, `podcasts: download episodes as admin`.
- Log lines keep legacy's text and prefixes (`[PodcastManager]`, `[FfmpegHelpers]`, `[ffmpegHelpers]`, `[fileUtils]`); levels as legacy.
- Every outbound request goes through `safeFetch` (`lib/safe-fetch.ts`) with `ctx.config.ssrf`; tests inject `SafeFetchHooks` through the service's second constructor argument (as `services/items/covers.ts` does).
- Port methods that legacy calls without `await` (`downloadEpisodes`, `createPodcastsFromFeedUrls`) return at once; their async work never rejects unhandled: an unexpected throw is logged with `logger.error` and the server keeps running (P2-R26 rule; one row in `server/porting/podcasts.md`, PD2).

## Area review focus

- **Two episodes with the same title** (daily news feeds). Expected: the second file gets ` (<download id>)` before the extension (`appendRandomId`), both episodes are added. Test in PD2.
- **An enclosure URL legacy cannot decode** (a lone `%`, as in `100%.mp3`) or without `enclosure.url`, from the cron or the download route. Legacy's `decodeURIComponent` throws inside an un-awaited async call and the process exits (a hostile feed stops the server on the next cron run). Expected: that episode and the ones after it in the batch are not queued (legacy's loop stops there), the error is logged, the server keeps running. Security fix with a porting row; test in PD1 and PD2.
- **The server stops (`docker stop`) during a download.** Expected: the fetch and the ffmpeg child are aborted, no untagged retry starts, nothing else is dequeued, no event after `stop()`, the partial file is left as a killed legacy process leaves it (**reversed 2026-12-23, upstream #1977:** the partial file is removed, a complete one stays); `stop()` resolves well inside 10 s. Test in PD2.
- **A feed whose enclosure is not what its extension says** (ffmpeg fails, or writes a file with no audio stream). Expected: the tagged file is removed, the episode is fetched again untagged (`downloadFile`) and added if ffprobe accepts it; a request error (DNS, 4xx/5xx, SSRF block, protocol change) is never retried. Tests in PD1 and PD2.
- **Auto-download with `maxEpisodesToKeep`** when episodes lack `publishedAt` or the oldest episode's file is already gone. Expected: only episodes with a `publishedAt` count and are candidates; the just-downloaded episode is never removed; a failed file removal keeps the episode row. Test in PD3.

## Files

- Create: `server/src/podcasts/episode-download.ts` (PD1), `server/src/podcasts/download-episode.ts` (PD1), `server/src/podcasts/download-service.ts` (PD2–PD4), `server/src/podcasts/opml-import.ts` (PD5)
- Create tests: `server/test/podcasts/episode-download.test.ts`, `server/test/podcasts/download-episode.test.ts`, `server/test/podcasts/download-service.test.ts`, `server/test/podcasts/episode-check.test.ts`, `server/test/podcasts/opml-import.test.ts`, `server/test/podcasts/legacy-ffmpeg-args.ts` (test helper: legacy's fluent command → argument array)
- Create contract: `contract/cases/p3-podcasts-downloads.ts`, `contract/sockets/podcasts.ts`
- Modify (area, Plan 2 files at the named lines; index shared-file list): `server/src/services/podcasts/check-new.ts` (PD4), `server/src/services/podcasts/create.ts` (PD5: `podcastValues` exported, `addCoverFile` public), `contract/stubs/podcasts.ts` (PD2 slow route), `server/porting/podcasts.md`
- Modify (shared, at the named lines only): `server/src/ports/real.ts` (`podcastDownloads` line), `server/src/background.ts` is not touched (SH4 already has the `downloads` slot; `ports/real.ts` fills it), `contract/cases/pending/plan3/podcasts.ts` (removed in PD5)
- `shared:` commits (cherry-picked by the coordinator): `lib/safe-fetch.ts` + `services/items/covers.ts` (PD1, `safeFetchOk`), `config.ts` (PD4, `maxFailedEpisodeChecks`, P3-R18). `FfmpegProgress.targetSize` is SH3's (P3-R8).

## Order and dependencies

One worker, in this order: PD1 → PD2 → PD4, then, once SC1 has merged into `feat/modernize-stack` (`git merge feat/modernize-stack`), PD3 → PD5 (P3-R19). PD3 imports SC1's `libraryFileFromPath` and `audioFileFromProbe` (`server/src/scanner/file-objects.ts`) and PD5 its `getFileTimestampsWithIno` (`server/src/scanner/file-utils.ts`). Never code PD3 or PD5 against a fake of them: the episode row's `audioFile` JSON and the item's stats are what the cases compare. If PD4 is done before SC1 merges, report to the coordinator and wait.

---

### Task PD1: Episode download object and the download itself

**Files:**
- Create: `server/src/podcasts/episode-download.ts`, `server/src/podcasts/download-episode.ts`, `server/test/podcasts/episode-download.test.ts`, `server/test/podcasts/download-episode.test.ts`, `server/test/podcasts/legacy-ffmpeg-args.ts`
- Modify (`shared:` commit): `server/src/lib/safe-fetch.ts`, `server/src/services/items/covers.ts` (+ its existing test still green)

**Interfaces:**
- Consumes: `FfmpegRunner.ffmpeg(args, { signal, stdin, onStderrLine, onProgress, onStart })`, `FfmpegResult` and `FfmpegProgress` with `targetSize` (SH3, P3-R8); `safeFetch`, `ProtocolChangeError`, `SafeFetchHooks` (`lib/safe-fetch.ts`); `sanitizeFilename` (`lib/upload-path.ts`); `RssPodcastEpisode` (`lib/podcast-feed.ts`); `LibraryItemExpanded`, `PodcastExpanded` (`services/library-items.ts`); `EpisodeDownloadJSON` (`ports.ts`); `AppConfig['ssrf']`, `AppConfig['podcastDownloadTimeout']`.
- Produces (`lib/safe-fetch.ts`, shared):
  ```ts
  /** axios-like guarded GET: throws `Error('Request failed with status code <n>')` for a non-2xx answer (body cancelled), and maps a
   *  `ProtocolChangeError` to legacy's follow-redirects text (P2-R40). `services/items/covers.ts#downloadImageFile` uses it too. */
  export function safeFetchOk(url: string, init: RequestInit & { timeoutMs?: number }, cfg: AppConfig['ssrf'], hooks?: SafeFetchHooks): Promise<Response>
  ```
  (always `stopOnProtocolChange: true`; the mapping is moved from `covers.ts:189-195`, not copied). **Reversed by upstream #5230:** neither the flag nor the mapping exists any more; redirects between http and https are followed.
- Produces (`podcasts/episode-download.ts`):
  ```ts
  /** Legacy `objects/PodcastEpisodeDownload`. */
  export class PodcastEpisodeDownload {
    readonly id: string; readonly rssPodcastEpisode: RssPodcastEpisode; readonly url: string
    readonly libraryItem: LibraryItemExpanded; readonly libraryId: string | null; readonly isAutoDownload: boolean
    isFinished: boolean; failed: boolean; appendRandomId: boolean; targetFilename: string
    startedAt: number | null; readonly createdAt: number; finishedAt: number | null
    /** Legacy `setData`; throws like legacy when the URL cannot be decoded or there is no `enclosure.url`. */
    static create(ep: RssPodcastEpisode, item: LibraryItemExpanded, isAutoDownload: boolean, libraryId: string | null): PodcastEpisodeDownload
    get libraryItemId(): string | null; get episodeTitle(): string; get targetPath(): string; get targetRelPath(): string
    get fileExtension(): string; get pubYear(): number | null
    setAppendRandomId(append: boolean): void
    setFinished(success: boolean): void
    toJSONForClient(): EpisodeDownloadJSON
  }
  ```
- Produces (`podcasts/download-episode.ts`):
  ```ts
  export interface DownloadNet { ssrf: AppConfig['ssrf']; podcastDownloadTimeout: number; hooks?: SafeFetchHooks }
  /** The ffmpeg arguments legacy's fluent command produces for this download, input `pipe:0` (exported for the parity test). */
  export function episodeDownloadArgs(dl: PodcastEpisodeDownload): string[]
  /** Legacy `ffmpegHelpers.downloadPodcastEpisode`: two User-Agents, then ffmpeg copy + tags. */
  export function downloadPodcastEpisode(dl: PodcastEpisodeDownload, runner: FfmpegRunner, net: DownloadNet, signal?: AbortSignal): Promise<{ success: boolean; isRequestError?: true }>
  /** Legacy `fileUtils.downloadFile(url, filepath)` without a content-type filter (the untagged retry). Rejects on failure. */
  export function downloadFile(url: string, filepath: string, net: DownloadNet, signal?: AbortSignal): Promise<void>
  ```

- [ ] **Step 1: `shared:` commit.** Write the failing test `safeFetchOk throws axios's status text and the protocol text` in the existing safe-fetch test file (stub server: 404 → `Request failed with status code 404`; http→https redirect in guarded mode → `Redirected request failed: Protocol "https:" not supported. Expected "http:"`; 200 → the `Response`). Run → FAIL. Implement; make `downloadImageFile` call it (its own content-type check stays). Run `cd server && bun test test/lib test/items` → PASS. Commit only those files: `shared: safeFetchOk, the axios-like guarded GET (P2-R40 mapping moved from covers)`.
- [ ] **Step 2: Write the failing tests** in `server/test/podcasts/episode-download.test.ts` (item fixture: a `LibraryItemExpanded` podcast at `/podcasts/Show`):
  - `toJSONForClient keys and values match legacy`: `Object.keys` equals `EpisodeDownloadJSON`'s order; `episodeDisplayTitle` from the RSS title (`null` without), `podcastTitle`, `podcastExplicit` (`!!`), `episodeType` defaults to `'full'`, `season`/`episode`/`publishedAt`/`guid` `?? null`, `libraryId || null`, `startedAt: null`.
  - `url is encodeURI'd unless already encoded`: `https://a/b c.mp3` → `https://a/b%20c.mp3`; `https://a/b%20c.mp3` unchanged.
  - `an undecodable url or a missing enclosure url throws` (`https://a/100%.mp3` → `URIError`; `{ enclosure: {} }` → `TypeError`).
  - `fileExtension`: `.../ep.M4A?x=1` → `m4a`; `.../ep.php` → `mp3`; `.../ep` → `mp3` (legacy `globals.SupportedAudioTypes`).
  - `targetFilename and targetPath`: title `  a/b: c  ` → `sanitizeFilename('a/b: c.mp3')`; `setAppendRandomId(true)` → `` `<title> (${id}).mp3` `` sanitized; `targetPath` is POSIX `item.path + '/' + filename`; empty title → `.mp3`.
  - `pubYear` is `new Date(publishedAt).getFullYear()` (local time, as legacy) or `null`.
  - `setFinished(false)` → `isFinished`, `failed`, `finishedAt` set.
- [ ] **Step 3: Write the failing tests** in `server/test/podcasts/download-episode.test.ts`. A local `Bun.serve` stands in for the feed host (`ssrf.disabled: true` except where the SSRF case says otherwise); a fake runner records `ffmpeg(args, opts)` and answers a configurable `FfmpegResult`:
  - `episodeDownloadArgs equals legacy's fluent arguments`: `legacy-ffmpeg-args.ts` exports `legacyEpisodeDownloadArgs(dl)`, which builds legacy's command exactly as `ffmpegHelpers.js:153-196` (`require` of `legacy/server/libs/fluentFfmpeg`, a `PassThrough` input, the same `addOption` / `outputOptions` / `-metadata` calls, `addOutput(targetPath)`) and returns `_getArguments()` with fluent's `pipe:0` input. Compared for: a full episode (every tag set, genres `['A','B']` → `genre=A;B`), an episode with no optional fields (only truthy tags appear, in legacy's key order), a description of 10 001 characters (trimmed to 10 000, `logger.warn` text checked), a title `it's ü #1 -x` and a target folder name starting with `-`.
  - `the first User-Agent that connects wins`: the stub answers 403 to `audiobookshelf (+https://audiobookshelf.org; like iTMS)` and 200 to `audiobookshelf (+https://audiobookshelf.org)` → one ffmpeg run whose `stdin` is the second response's body; headers `Accept: */*`.
  - `both User-Agents failing is a request error, ffmpeg never runs` → `{ success: false, isRequestError: true }`; same for an SSRF-blocked host (guarded mode, `127.0.0.1` not whitelisted) and for an http→https redirect (P2-R40: `safeFetchOk` used with `timeoutMs: podcastDownloadTimeout`).
  - `ffmpeg exit 0 is success; a non-zero exit or a kill is { success: false }` and logs `[FfmpegHelpers] downloadPodcastEpisode: Error <fluent's error text>` plus the full stderr dump line `Full stderr dump for episode url "<url>": …` when stderr had lines.
  - `an aborted signal aborts the fetch and the ffmpeg run` (the runner receives the same signal).
  - `downloadFile writes the body to the path`, rejects on a non-2xx with `Request failed with status code 404` (logged `[fileUtils] Failed to download file "<path>"`), sends `User-Agent: audiobookshelf (+https://audiobookshelf.org)`, uses `timeoutMs: 30000`.
  - `real run`: with the real `FfmpegRunner` and the stub serving `server/test/fixtures/media/tiny.mp3`, the output file exists and `runner.ffprobeJson(out).format.tags` has `album`, `artist`, `title`, `podcast` = `1` (skipped only when `Bun.which('ffmpeg')` is null; CI has it).
- [ ] **Step 4: Run** `cd server && bun test test/podcasts/episode-download.test.ts test/podcasts/download-episode.test.ts` → FAIL (modules missing).
- [ ] **Step 5: Implement** `PodcastEpisodeDownload` (ids `crypto.randomUUID()`) and `download-episode.ts`. `downloadPodcastEpisode` streams the response body into ffmpeg through `opts.stdin`; logs `[ffmpegHelpers] Successfully connected with User-Agent: …` (debug), the per-agent `warn` with `error.message`, the all-failed `error`; `onStart` logs `[FfmpegHelpers] downloadPodcastEpisode: Cmd: <cmd>` (debug); `onProgress` logs legacy's estimate line from `targetSize` and `enclosure.length`; exit 0 logs `… Complete` (debug). `downloadFile` writes with `Bun.write(filepath, response)` and keeps legacy's 5 % debug progress log.
- [ ] **Step 6: Run** the two files → PASS; then the task gates (see header).
- [ ] **Step 7: Commit** `feat(server): podcast episode download object and ffmpeg download (PD1)`

### Task PD2: Download queue service, events, stop, wiring

**Files:**
- Create: `server/src/podcasts/download-service.ts`, `server/test/podcasts/download-service.test.ts`, `contract/sockets/podcasts.ts`
- Modify: `server/src/ports/real.ts` (the `podcastDownloads` line and the `downloads` slot), `contract/stubs/podcasts.ts` (one route), `server/porting/podcasts.md`

**Interfaces:**
- Consumes: PD1; `PortContext` (SH1): `ctx.ports().tasks.createAndAddTask` / `taskFinished`, `ctx.ports().realtime.emitter`, `ctx.ports().watcher.addIgnoreDir` / `removeIgnoreDir` / `ignoreDownloadingPath` / `unignoreDownloadingPath` (P3-R1); `ctx.deps().media` (SH4: the `FfmpegRunner`).
- Produces:
  ```ts
  export class PodcastDownloadService implements PodcastDownloadPort, BackgroundService {
    constructor(ctx: PortContext, opts?: { fetchHooks?: SafeFetchHooks })
    // PodcastDownloadPort: getDownloadQueueDetails, getEpisodeDownloadsInQueue, currentDownload, downloadEpisodes, clearDownloadQueue,
    //   createPodcastsFromFeedUrls (PD5), runEpisodeCheck (PD4)
    /** Legacy `scanAddPodcastEpisodeAudioFile` for the current download: true when the episode was added (PD3). */
    protected addDownloadedEpisode(dl: PodcastEpisodeDownload): Promise<boolean>
    start(): Promise<void>   // resolves at once (legacy has no start-up work)
    /** Aborts the running download (fetch and ffmpeg), drops the queue, starts and emits nothing more. */
    stop(): Promise<void>
  }
  ```
  `ports/real.ts`: `podcastDownloads: downloads` and `background.downloads = downloads` where `const downloads = new PodcastDownloadService(ctx)`.

- [ ] **Step 1: Write the failing tests** in `server/test/podcasts/download-service.test.ts`. The service gets a `PortContext` whose `ports()` is `recordingPorts().ports` and whose `deps().media` is a fake runner; `download-episode.ts`'s network is the local stub; `addDownloadedEpisode` is overridden in a test subclass to answer a scripted boolean:
  - `downloadEpisodes starts the first and queues the rest`: two episodes → `tasks.createAndAddTask('download-podcast-episode', { text: 'Downloading episode', key: 'MessageDownloadingEpisode' }, { text: 'Downloading episode "<title>".', key: 'MessageTaskDownloadingEpisodeDescription', subs: ['<title>'] }, false, { libraryId, libraryItemId })`, `emitter('episode_download_started', json)`, then `emitter('episode_download_queued', json2)`; `getEpisodeDownloadsInQueue(itemId)` and `getDownloadQueueDetails()` answer the queued JSON; `currentDownload()` the first one's JSON.
  - `getDownloadQueueDetails(libraryId)` filters the queue by library and leaves `currentDownload` `undefined` when the current one is another library's.
  - `the same url for the same item is not queued twice` (in queue: warn `Episode already in queue: "<current download's title>"`, legacy's wrong title kept; being downloaded: warn `Episode download already in progress for "<title>"`); `the same url for another item is queued`.
  - `a target file that exists gets appendRandomId` (the second same-titled download's `targetFilename` ends with `` ` (${id}).mp3` ``).
  - `the watcher ignores the item folder and the target path while downloading`: `addIgnoreDir(item.path)`, `ignoreDownloadingPath(targetPath)` before ffmpeg; `removeIgnoreDir`, `unignoreDownloadingPath` after `episode_download_finished`.
  - `a missing item folder is created` (warn text as legacy).
  - `success`: `addDownloadedEpisode` → true → `setFinished(true)`, `task.setFinished()`, `taskFinished(task)`, `episode_download_finished` with `isFinished: true, failed: false`, then the next queued download starts.
  - `ffmpeg failure retries untagged`: runner exit 1 → `downloadFile` to the same `targetPath` → `addDownloadedEpisode` again; when that one answers false the file is removed (`[PodcastManager] Failed to scan and add podcast episode audio file - removing file`) and the task fails with `{ text: 'Failed', key: 'MessageTaskFailed' }`.
  - `a request error is not retried` (`isRequestError`) and fails the task.
  - `addDownloadedEpisode false after a good ffmpeg run removes the file, then retries untagged` (legacy order).
  - `clearDownloadQueue(itemId)` drops only that item's queued downloads, logs `Clearing downloads in queue for item "<id>" (<n>)`, emits `episode_download_queue_cleared` with `itemId`; `clearDownloadQueue()` drops all, logs `Clearing all downloads in queue (<n>)`, emits nothing; `on an empty queue` nothing at all, even with an id of an item that has queued nothing (legacy's queue-wide check).
  - `an episode legacy cannot set up stops the batch there`: episodes `[ok, { enclosure: { url: 'https://a/100%.mp3' } }, ok2]` → `ok` started, `ok2` never queued, `logger.error` logged, `downloadEpisodes` does not throw and nothing rejects unhandled (bun test fails on an unhandled rejection).
  - `stop aborts the running download`: ffmpeg fake that waits on the signal → after `stop()`: the runner saw the abort, no `downloadFile` retry, no `episode_download_finished`, no `task_finished`, the queued one never starts, `getDownloadQueueDetails().queue` is `[]`; `stop()` resolves under 1 s.
- [ ] **Step 2: Socket cases** in `contract/sockets/podcasts.ts` (`env: { SSRF_REQUEST_FILTER_WHITELIST: '127.0.0.1' }`, `mutates: true`, admin client recording `task_started`, `task_finished`, `episode_download_started`, `episode_download_queued`, `episode_download_finished`, `episode_download_queue_cleared`; `allow` only download ids and timestamps, each with a reason comment). Add stub route `GET /podcasts/slow-episode.mp3` (waits 1500 ms, then the same `episodeMp3`) to `contract/stubs/podcasts.ts`.
  - `sockets: podcasts download fails on a missing enclosure`: POST `/api/podcasts/<item>/download-episodes` with one episode at `{{stubOrigin}}/podcasts/missing/ep.mp3` (404) → wait for `episode_download_finished` (`failed: true`); no retry on either server.
  - `sockets: podcasts queue then clear`: POST two episodes (`slow-episode.mp3`, then `episode.mp3` with another title) → wait for `episode_download_queued`; `GET /api/podcasts/<item>/clear-queue` → wait for `episode_download_queue_cleared`; wait for `episode_download_finished`; `sleep` 500 → no second `episode_download_started`.
- [ ] **Step 3: Run** `cd server && bun test test/podcasts/download-service.test.ts` → FAIL; `bun contract/src/run.ts --case "sockets: podcasts"` → diffs (no-op port).
- [ ] **Step 4: Implement** the service, legacy `startPodcastEpisodeDownload` step by step (`PodcastManager.js:73-187`): the next download starts with `void this.start…(this.queue.shift())` inside a `try/catch` that logs; `downloadEpisodes` wraps legacy's loop the same way. One `AbortController` per running download; `stop()` sets `stopped`, aborts it and awaits the running chain. Wire `ports/real.ts`. Add the porting row: "`downloadEpisodes` / cron with an undecodable or missing enclosure URL — legacy: unhandled rejection, process exits — here: logged, the batch stops at that episode, server keeps running — legacy security fix (P2-R26): a hostile feed could stop the server on every cron run. Pinned in `server/test/podcasts/download-service.test.ts`."
- [ ] **Step 5: Run** the test file and the two socket cases → PASS / no diffs; the task gates; `bun contract/src/run.ts --case podcasts` → no diffs (Plan 2's `checknew` cases now really queue downloads of 404 enclosures on both servers).
- [ ] **Step 6: Commit** `feat(server): podcast download queue service with events and stop (PD2)`

### Task PD3: Add the downloaded episode (`scanAddPodcastEpisodeAudioFile`, oldest-episode removal)

**Files:**
- Modify: `server/src/podcasts/download-service.ts`, `server/test/podcasts/download-service.test.ts`, `contract/sockets/podcasts.ts`
- Create: `contract/cases/p3-podcasts-downloads.ts` (the download case); modify `contract/cases/pending/plan3/podcasts.ts` (that case removed)

**Interfaces:**
- Consumes: `probe(runner, file)` (SH3); SC1's `libraryFileFromPath(path, relPath): Promise<LibraryFileObject>` and `audioFileFromProbe(libraryFile, probeData): AudioFileObject` (`server/src/scanner/file-objects.ts`, `-scanner.md` Interfaces; set `index = 1` on the result as `PodcastManager.probeAudioFile` does); `deps.libraryItems.getExpandedById`; `removeMediaItemsFromPlaylists(deps, ids)` (`services/playlist-core.ts`); `podcastEpisodeToOldJSONExpanded(ep, itemId)` (`serializers/podcast.ts`); `libraryItemToOldJSONExpanded` (`serializers/library-item.ts`); `ctx.ports().notifications.onPodcastEpisodeDownloaded(item, episode)` (P3-R1).
- Produces: `addDownloadedEpisode` (PD2's declaration), private `removeOldestEpisode(item, justDownloadedId): Promise<PodcastEpisodeRow | null>`, and PD's port of legacy `fileUtils.removeFile(path): Promise<boolean>` (logs `[fileUtils] Failed remove file "<path>"` and answers false), used by PD2 and PD3 (P3-R17: PD is its only Plan 3 owner).

- [ ] **Step 1: Write the failing tests** (fixture DB copy, the fixture podcast item, `tiny.mp3` copied into its folder as the "download"; the test drives `addDownloadedEpisode` directly):
  - `the episode row matches createFromRssPodcastEpisode`: `index: null`, season/episode/episodeType/title/subtitle/description/pubDate/publishedAt from the RSS episode, `enclosureURL`/`enclosureSize`/`enclosureType` `|| null`, `extraData` `{ guid }` only with a guid, `audioFile` the SC1 audio file JSON with `index: 1`, `chapters` from the audio file when it has any, else the RSS chapters, else `[]`.
  - `the item gains the library file, size is recomputed from every library file, numEpisodes follows` (saved only when changed), `item_updated` then `episode_added` (`podcastEpisodeToOldJSONExpanded` + `libraryItem: libraryItemToOldJSONExpanded(item)`) emitted in that order.
  - `a probe error answers false` (`[PodcastManager] Podcast Episode downloaded but failed to probe "<path>"`); `an item deleted meanwhile answers false` (`… library item was not found <id>`).
  - `auto download over maxEpisodesToKeep removes the oldest dated episode`: `maxEpisodesToKeep: 2`, three dated episodes + the new one → the oldest's file removed, its playlist entries and media progress deleted, its row deleted, its library file (by `ino`) dropped; an undated episode is never counted nor removed; the new one never removed; a removal failure (`removeFile` false) keeps the row (`Failed to remove oldest episode`).
  - `a manual download never removes episodes and never notifies`; `an auto download calls notifications.onPodcastEpisodeDownloaded(item, episode)` without awaiting it.
- [ ] **Step 2: Socket and HTTP cases.** `contract/sockets/podcasts.ts`: `sockets: podcasts download episode` — POST one episode at `{{stubOrigin}}/podcasts/episode.mp3` → wait for `episode_download_finished` (`timeoutMs: 20000`); records also `item_updated`, `episode_added`; `dbTables: ['libraryItems', 'podcasts', 'podcastEpisodes']`. Move `podcasts: download episodes as admin` from the pending file into `contract/cases/p3-podcasts-downloads.ts` without `dbTables` (comment: the download outlives the response; `sockets: podcasts download episode` compares the rows after it finishes; a mutating case gets its own server pair, so the download dies with it).
- [ ] **Step 3: Run** the test file → FAIL; the new socket case → diffs.
- [ ] **Step 4: Implement** `addDownloadedEpisode` per `PodcastManager.js:192-266` and `removeOldestEpisode` per `:273-300`; the episode insert, the item save (`libraryFiles`, `size`, `updatedAt`), the deletes of the removed episode and the `numEpisodes` save each in the house transaction idiom, in legacy's order. Legacy's `PodcastEpisode` count-cache hook is not ported (same comment as `services/podcasts/episodes.ts:291`).
- [ ] **Step 5: Run** → PASS / no diffs; task gates.
- [ ] **Step 6: Commit** `feat(server): add downloaded podcast episodes, keep maxEpisodesToKeep (PD3)`

### Task PD4: `runEpisodeCheck` (cron entry point)

**Files:**
- Modify: `server/src/podcasts/download-service.ts`, `server/src/services/podcasts/check-new.ts`, `server/test/podcasts/check-new.test.ts` (still green), `server/porting/podcasts.md` (none expected)
- Create: `server/test/podcasts/episode-check.test.ts`
- Modify (`shared:` commit): `server/src/config.ts` + its test

**Interfaces:**
- Consumes: `deps.areas.podcasts.checkNew.checkPodcastForNewEpisodes` (A6.3 (a)); `ctx.ports().notifications.onRSSFeedFailed` / `onRSSFeedDisabled` (P3-R1).
- Produces: `AppConfig.maxFailedEpisodeChecks: number` (`toNumber(env.MAX_FAILED_EPISODE_CHECKS, 24)`, legacy `Server.js:119`: unset or `abc` → 24, `0` and `''` → 0 = never disable); `PodcastCheckNewService.finishEpisodeCheck(item: PodcastItem): Promise<void>` — the two saves and the `item_updated` emit that end `checkAndDownloadNewEpisodes` today, moved there (podcast: `lastEpisodeCheck`, `autoDownloadEpisodes`, `updatedAt`; then the item's `updatedAt`), used by both; `PodcastDownloadService.runEpisodeCheck(item): Promise<boolean>`. *Note (PD4, legacy wins):* `autoDownloadEpisodes` is not saved on every check but only when the check turned it off (`finishEpisodeCheck(item, { autoDownloadEpisodes: false })`): Sequelize saves changed fields only, and writing the item's older value would undo a change a user made while the feed was fetched.

- [ ] **Step 1: `shared:` commit.** Failing config test for the four `MAX_FAILED_EPISODE_CHECKS` values above → implement → PASS → commit `shared: config MAX_FAILED_EPISODE_CHECKS (legacy Server.js:119)`.
- [ ] **Step 2: Write the failing tests** in `server/test/podcasts/episode-check.test.ts` (`checkNew` replaced by a fake on `deps().areas.podcasts`):
  - `checks after the latest episode publishedAt, else lastEpisodeCheck, else 0`, passing `item.media.maxNewEpisodesToDownload`.
  - `new episodes are downloaded as auto downloads` (`downloadEpisodes(item, eps, true)` path: the first download's JSON has the item) and the failure count is cleared.
  - `null (failed check) counts failures per item`: `maxFailedEpisodeChecks: 3` → calls 1 and 2 `onRSSFeedFailed(feedURL, n, title)` (warn text), call 3 `onRSSFeedDisabled(feedURL, 3, title)`, `autoDownloadEpisodes` saved `false`, answer `false`, counter reset (call 4 counts 1 again); with `maxFailedEpisodeChecks: 0` never disabled.
  - `every run saves lastEpisodeCheck and the item's updatedAt and emits item_updated`, and answers `item.media.autoDownloadEpisodes`.
  - `checkAndDownloadNewEpisodes is unchanged` (existing `check-new.test.ts` passes after the move to `finishEpisodeCheck`).
- [ ] **Step 3: Run** → FAIL.
- [ ] **Step 4: Implement** per `PodcastManager.js:325-370`; the failure map is a `Map<string, number>` on the service; the notification calls are `void`ed as legacy. `getLatestEpisodePublishedAt` inline: the largest `publishedAt.valueOf()` above 0.
- [ ] **Step 5: Run** → PASS; task gates.
- [ ] **Step 6: Commit** `feat(server): podcast runEpisodeCheck for the cron (PD4)`

### Task PD5: OPML import (`createPodcastsFromFeedUrls`)

**Files:**
- Create: `server/src/podcasts/opml-import.ts`, `server/test/podcasts/opml-import.test.ts`
- Modify: `server/src/podcasts/download-service.ts` (delegates), `server/src/services/podcasts/create.ts` (export `podcastValues`; `addCoverFile` becomes public with a `logPrefix` argument, `'[PodcastController]'` at its existing caller), `contract/cases/p3-podcasts-downloads.ts`, `contract/sockets/podcasts.ts`, `contract/cases/pending/plan3/podcasts.ts` (`git rm`: empty)

**Interfaces:**
- Consumes: `getPodcastFeed(url, ctx.config)`; `sanitizeFilename`; `podcastValues`, `PodcastCreateService.addCoverFile(item, cover, '[PodcastManager]')` via `deps.areas.podcasts.create`; `getFileTimestampsWithIno` (`scanner/file-utils.ts`, SC1.3, P3-R19; legacy-shaped `false` on a failed stat); `deps.areas.items.uploadCoverFromUrl(item, url, true)`; `ctx.ports().tasks.createAndAddTask` / `createAndEmitFailedTask` / `taskFinished`; `ctx.ports().cron.checkUpdatePodcastCron(item)` (legacy passed `cronManager`).
- Produces: `export function importPodcastsFromFeedUrls(ctx: PortContext, urls: string[], folder: LibraryFolderRow, autoDownloadEpisodes: boolean): Promise<void>`; `createPodcastsFromFeedUrls` calls it with `void` and a `.catch` that logs.

- [ ] **Step 1: Write the failing tests** (fixture DB copy, a temp library folder, feeds from a local stub with `ssrf.disabled`):
  - `opens an opml-import task with legacy's strings` (`{ text: 'OPML import', key: 'MessageTaskOpmlImport' }`, `{ text: 'Creating podcasts from 2 RSS feeds', key: 'MessageTaskOpmlImportDescription', subs: [2] }`, `showSuccess: true`, no data) and finishes it with `{ text: 'Added 1 podcasts', key: 'MessageTaskOpmlImportFinished', subs: [1] }`.
  - `a feed that fails or has no episodes emits a failed opml-import-feed task` (`'OPML import feed'` / `Importing RSS feed "<url>"` / `'Failed to get podcast feed'`, keys as legacy) and goes on.
  - `an existing item path`, `a folder that cannot be created` and `a failing insert` each emit their failed task (`Podcast already exists at path`, `Failed to create podcast folder`, `Failed to create podcast library item`) and go on.
  - `the podcast row is createFromRequest's` (`podcastValues` with legacy's OPML payload: `releaseDate: ''`, `genres` = feed categories, `imageUrl` = feed image, empty iTunes fields, `language: ''`), the item has `relPath` = the sanitized title, `path` = POSIX `folder.path/<title>`, folder stats from `getFileTimestampsWithIno`.
  - `an http cover is downloaded into the item folder and added as a library file`; a failed cover logs `[PodcastManager] Download cover error from "<url>": <error>` and the item stays.
  - `item_added` is emitted with the created item (no `scanVersion` key, as `PodcastCreateService.create`), and `cron.checkUpdatePodcastCron(item)` is called only with `autoDownloadEpisodes`.
- [ ] **Step 2: Cases.** Move `podcasts: opml create as admin` into `contract/cases/p3-podcasts-downloads.ts` with the feed `{{stubOrigin}}/podcasts/local-feed.xml` (its cover URL stays on the stub) and no `dbTables` (comment as in PD3). `contract/sockets/podcasts.ts`: `sockets: podcasts opml import` — POST `/api/podcasts/opml/create` with `local-feed.xml` and `error.xml` → wait for `task_finished`; records `task_started`, `task_finished`, `item_added`; `dbTables: ['libraryItems', 'podcasts', 'podcastEpisodes']`. `git rm contract/cases/pending/plan3/podcasts.ts`.
- [ ] **Step 3: Run** → FAIL / diffs.
- [ ] **Step 4: Implement** per `PodcastManager.js:526-741`: the podcast and item inserts in one `db.transaction(fn, { behavior: 'immediate' })`; the expanded item from `deps.libraryItems.getExpandedById`.
- [ ] **Step 5: Run** → PASS / no diffs; task gates; `ls contract/cases/pending/plan3/podcasts.ts` → no such file.
- [ ] **Step 6: Commit** `feat(server): opml podcast import over the download port (PD5)`

---

## Self-review notes

- Coverage: every `PodcastManager` method lands in a task or in Plan 2 (`checkPodcastForNewEpisodes`, `checkAndDownloadNewEpisodes`, `findEpisode`, OPML parse/generate: Plan 2); `PodcastEpisodeDownload` PD1; `downloadPodcastEpisode` PD1; `downloadFile` PD1; `scanAddPodcastEpisodeAudioFile`, `getRemoveOldestEpisode`, `probeAudioFile` PD3; `runEpisodeCheck` PD4; `createPodcastsFromFeedUrls` PD5; queue, getters, `clearDownloadQueue` PD2. Index PD bullet: P2-R40 PD1, A6.3 (a) PD4, A6.3 (b) + queue-wide check PD2, both pending cases PD3/PD5.
- Parity proofs: ffmpeg argument list vs legacy fluent (PD1) plus a real run; socket cases for every event the area emits (`episode_download_*`, `episode_added`, tasks, `item_added`, `item_updated`); DB rows compared after the download finishes (socket case `dbTables`).
- Names checked against SH1/SH3/SH4 Interfaces (`createAndAddTask`, `createAndEmitFailedTask`, `ignoreDownloadingPath`, `onPodcastEpisodeDownloaded`, `onRSSFeedFailed`, `BackgroundServices.downloads`, `ctx.deps().media`).
