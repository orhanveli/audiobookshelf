# Plan 2 · A6 Podcasts

> Part of Plan 2. Read the index first: `docs/superpowers/plans/2026-12-08-plan-2-backend-api-areas.md` (Global Constraints, Review Focus, the Plan 3 seam, branches and merging), then the Interfaces blocks of the shared tasks in `2026-12-08-plan-2-shared.md` (S1–S7, referred to below by number). Branch `modernize/p2-podcasts`. Deviations go in `server/porting/podcasts.md`. Every task follows `server/PORTING.md` and ends with: `bun contract/src/run.ts --case podcasts:` → no diffs, `cd server && bun test` → pass, `bunx tsc --noEmit -p server` and `-p contract` → clean, then its commit.

**Owns:** `server/src/routes/api/podcasts.ts`, `server/src/areas/podcasts.ts`, `server/src/services/podcasts/**`, `server/src/http/podcast.ts`, `server/src/lib/{podcast-feed,opml}.ts`, `server/test/podcasts/**`, `contract/cases/podcasts*.ts`, `contract/stubs/podcasts.ts` (a podcast RSS feed and its episode/cover files, keys under `/podcasts/`), `contract/cases/pending/plan3/podcasts.ts`, `contract/cases/pending/podcasts-needs-metadata.ts`.

**Produces for other areas** (`PodcastsArea`, plain exports):
- `getPodcastFeed(feedUrl: string, cfg: Pick<AppConfig, 'ssrf' | 'podcastDownloadTimeout'>, excludeEpisodeMetadata?: boolean): Promise<PodcastFeed | null>` (`lib/podcast-feed.ts`, legacy `utils/podcastUtils.js` `getPodcastFeed` + `parsePodcastRssFeedXml`, fetched with S3 `safeFetch(url, { timeoutMs: cfg.podcastDownloadTimeout }, cfg.ssrf)`; callers pass `deps.config`, since nothing else may read `process.env`). Used by A7 (`quickMatchPodcastEpisodes`) and by Plan 3 (episode download checks).
- `findMatchingEpisodesInFeed(feed, searchTitle: string)` (legacy fuse.js search: port the vendored `legacy/server/libs/fusejs` usage; no npm dependency, S3 installed every Plan 2 dependency). Used by A7.

## Inventory

Legacy: `routers/ApiRouter.js:94, 249-265`, `controllers/PodcastController.js`, `LibraryController.getOPMLFile`, `utils/podcastUtils.js`, `utils/parsers/parseOPML.js`, `utils/generators/opmlGenerator.js`.

| Route | Legacy handler | Task |
|---|---|---|
| `POST /api/podcasts` | `create` | A6.1 |
| `POST /api/podcasts/feed` | `getPodcastFeed` | A6.1 |
| `POST /api/podcasts/opml/parse` | `getFeedsFromOPMLText` | A6.1 |
| `POST /api/podcasts/opml/create` | `bulkCreatePodcastsFromOpmlFeedUrls` | A6.1 (`PodcastDownloadPort.createPodcastsFromFeedUrls`; success blocked on Plan 3) |
| `GET /api/libraries/:id/opml` | `LibraryController.getOPMLFile` | A6.1 |
| `POST /api/podcasts/episodes/batch/get` | `batchGetEpisodes` | A6.2 |
| `POST /api/podcasts/episodes/batch/update` | `batchUpdateEpisodes` | A6.2 |
| `POST /api/podcasts/episodes/batch/delete` | `batchDeleteEpisodes` | A6.2 |
| `POST /api/podcasts/episodes/batch/download` | `batchDownloadEpisodes` (zip) | A6.2 |
| `GET /api/podcasts/:id/episode/:episodeId` | `getEpisode` | A6.2 |
| `PATCH /api/podcasts/:id/episode/:episodeId` | `updateEpisode` | A6.2 |
| `DELETE /api/podcasts/:id/episode/:episodeId` | `removeEpisode` | A6.2 |
| `GET /api/podcasts/:id/search-episode` | `findEpisode` | A6.2 |
| `GET /api/podcasts/:id/checknew` | `checkNewEpisodes` | A6.3 (feed check here; downloads via `PodcastDownloadPort`) |
| `GET /api/podcasts/:id/downloads` | `getEpisodeDownloads` | A6.3 |
| `GET /api/podcasts/:id/clear-queue` | `clearEpisodeDownloadQueue` | A6.3 |
| `POST /api/podcasts/:id/download-episodes` | `downloadEpisodes` | A6.3 (`PodcastDownloadPort`, blocked on Plan 3 beyond validation) |
| `POST /api/podcasts/:id/match-episodes` | `quickMatchEpisodes` | A6.3 (calls `deps.areas.metadata.quickMatchPodcastEpisodes`, A7) |

`/podcasts/:id/*` routes use `requirePodcastItem` (`http/podcast.ts`, legacy `PodcastController.middleware`: item 404, not a podcast **500**, access 403, DELETE needs `canDelete`, PATCH/POST need `canUpdate`).

Byte-producing parsers follow the Global Constraints rule: `xml2js@0.5.0` and `htmlparser2@8.0.1` (the versions `legacy/package-lock.json` resolves; S3 installed both), or a TypeScript port with a byte-parity test.

### Task A6.1: Podcast create, feed parsing, OPML

**Files:**
- Create: `server/src/lib/podcast-feed.ts`, `server/src/lib/opml.ts`, `server/src/services/podcasts/create.ts`, `server/test/podcasts/podcast-feed.test.ts`, `server/test/podcasts/opml.test.ts`, `contract/stubs/podcasts.ts`, `contract/cases/podcasts-create.ts`
- Modify: `routes/api/podcasts.ts`, `areas/podcasts.ts` (`xml2js` and `htmlparser2` are already installed by S3)

**Interfaces:**
- Consumes: S3 `safeFetch`, `AppConfig.ssrf` / `podcastDownloadTimeout`; A2 `deps.areas.items.uploadCoverFromUrl` (request time); `ports.cron.checkUpdatePodcastCron(item)`, `ports.realtime.libraryItemEmitter('item_added')`, `ports.podcastDownloads.createPodcastsFromFeedUrls(urls, folder, autoDownloadEpisodes)`; S6 `userPermissionPodcastWhere`.
- Produces: `getPodcastFeed`, `findMatchingEpisodesInFeed` (top); `parseOpml(text: string): Array<{ title: string; feedUrl: string }>`; `generateOpml(podcasts): string`.

- [ ] **Step 1: Unit tests** `podcast-feed.test.ts`: parsing the stub feed (`contract/stubs/podcasts.ts` exports the XML as a constant) gives the same JSON as legacy's `parsePodcastRssFeedXml` (captured into `server/test/fixtures/podcast-feed.json`), including `itunes:duration` in `HH:MM:SS`, `MM:SS` and seconds, HTML-sanitized descriptions, enclosures; a non-RSS body → `null`; an SSRF-blocked URL → `null` with legacy's log line. `opml.test.ts`: parse a 3-feed OPML (nested outlines), generate OPML for the fixture podcast equal to legacy's bytes.
- [ ] **Step 2: Contract cases** (`env: { SSRF_REQUEST_FILTER_WHITELIST: '127.0.0.1' }` where the stub is fetched): `POST /podcasts/feed` with `{{stubOrigin}}/podcasts/feed.xml` (admin; user 403; missing `rssFeed` 400; a URL the stub answers with 500 → 404 `Podcast RSS feed request failed or invalid response data`), the same URL without the whitelist env (legacy's SSRF answer); `POST /podcasts/opml/parse` (admin; empty 400); `POST /podcasts/opml/create` as user (403), missing folder (400); the admin success case goes to `pending/plan3/podcasts.ts`; `POST /podcasts` (`mutates`, `dbTables: ['libraryItems','podcasts','podcastEpisodes']`, `files` on the new folder; existing path 400, unknown folder 404, cover URL from the stub); `GET /libraries/:id/opml` per actor (XML bytes; book library behaves as legacy).
- [ ] **Step 3: Run** → FAIL. **Step 4: Implement.** **Step 5: Run** → PASS. **Step 6: Commit** `feat(server): podcast feeds, creation and OPML`

### Task A6.2: Episodes

**Files:**
- Create: `server/src/services/podcasts/episodes.ts`, `server/src/http/podcast.ts`, `server/test/podcasts/episodes.test.ts`, `contract/cases/podcasts-episodes.ts`
- Modify: `routes/api/podcasts.ts`

**Interfaces:**
- Consumes: S5 serializers (`podcastEpisodeToOldJSON*`), `saveMetadataFile`; S6 `checkCanAccessLibraryItem`; S7 `removeMediaItemsFromPlaylists`; S3 `zipResponse`; `ports.realtime`.
- Produces: `requirePodcastItem: MiddlewareHandler<AppEnv>` (sets `c.set('libraryItem', …)`, the variable S6 declares through `ContextVariableMap`; no new declaration), attached per route.

- [ ] **Step 1: Contract cases**: `GET /podcasts/:id/episode/:episodeId` per actor (`restricted` 403 on the podcast library; unknown episode 404; book item id → 500, legacy quirk); `PATCH` (title, `season`, bad body 400; `guest` 403; `mutates`, `dbTables: ['podcastEpisodes']`); `DELETE` (soft, and `hard=1` with `files`) of podcast episode 1, which is the only entry of `admin`'s second fixture playlist (S2): `dbTables` adds `playlists` and `playlistMediaItems`, and the playlist is gone afterwards on both servers; `batch/get`, `batch/update`, `batch/delete` (400/403/404/500 paths as legacy); `batch/download` (zip bytes; `canDownload` 403); `GET /podcasts/:id/search-episode?title=` against the stub feed (setup points the feed URL at `{{stubOrigin}}/podcasts/feed.xml`, whitelist env; podcast without a feed URL → 400 `Podcast does not have an RSS feed URL`; missing `title` → 500).
- [ ] **Step 2: Unit test**: episode delete emits `item_updated` with the expanded item and calls `removeMediaItemsFromPlaylists([episodeId])`; on a fixture copy, deleting podcast episode 1 records `playlist_removed` to `admin` (its playlist held only that episode).
- [ ] **Step 3: Run** → FAIL. **Step 4: Implement.** **Step 5: Run** → PASS. **Step 6: Commit** `feat(server): podcast episodes`

### Task A6.3: New-episode check, download queue, episode matching

**Files:**
- Create: `server/src/services/podcasts/check-new.ts`, `server/test/podcasts/check-new.test.ts`, `contract/cases/podcasts-queue.ts`, `contract/cases/pending/plan3/podcasts.ts`
- Modify: `routes/api/podcasts.ts`

**Interfaces:**
- Consumes: `getPodcastFeed` (with `deps.config`); `ports.podcastDownloads` (`getEpisodeDownloadsInQueue(libraryItemId)` for `GET /podcasts/:id/downloads`, `downloadEpisodes(item, episodes, isAutoDownload?)`, `clearDownloadQueue`); `ports.realtime.emitter('episode_download_queue_cleared', …)`; `deps.areas.metadata.quickMatchPodcastEpisodes(item: LibraryItemExpanded, options: { overrideDetails?: boolean }): Promise<number>` (A7, request time; until A7 merges the success case waits in `pending/podcasts-needs-metadata.ts`).
- Produces: `checkPodcastForNewEpisodes(item, limit: number | null): Promise<unknown[] | null>` (legacy `PodcastManager.checkPodcastForNewEpisodes`, the part that fetches and compares; queueing goes through the port). Plan 3's podcast cron calls it.

- [ ] **Step 1: Contract cases**: `GET /podcasts/:id/checknew` as admin with the fixture podcast's `feedURL` pointed at the stub (setup `PATCH /items/:id/media` `{ metadata: { feedUrl: '{{stubOrigin}}/podcasts/feed.xml' } }`, whitelist env) → new episodes list (the downloads themselves are not observable over HTTP); without a feed URL (400); as user (403); `GET /podcasts/:id/downloads` (empty queue both); `GET /podcasts/:id/clear-queue` (admin 200; user 403); `POST /podcasts/:id/download-episodes` as user (403) and with an empty body (400) live, admin success in `pending/plan3/podcasts.ts`; `POST /podcasts/:id/match-episodes` (admin; user 403).
- [ ] **Step 2: Unit test** with recording ports: `checknew` with two new episodes calls `podcastDownloads.downloadEpisodes` once with the expanded item, both episodes and `isAutoDownload: false` (legacy `PodcastManager.js:425`), sets `lastEpisodeCheck`, and emits `item_updated`; `POST /podcasts/:id/download-episodes` calls it with the item, the body's episodes and no flag (`PodcastController.js:628`).
- [ ] **Step 3: Run** → FAIL. **Step 4: Implement.** **Step 5: Run** → PASS. **Step 6: Commit** `feat(server): podcast new-episode check, queue routes, episode matching`
