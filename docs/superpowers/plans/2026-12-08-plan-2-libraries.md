# Plan 2 · A1 Libraries

> Part of Plan 2. Read the index first: `docs/superpowers/plans/2026-12-08-plan-2-backend-api-areas.md` (Global Constraints, Review Focus, the Plan 3 seam, branches and merging), then the Interfaces blocks of the shared tasks in `2026-12-08-plan-2-shared.md` (S1–S7, referred to below by number). Branch `modernize/p2-libraries`. Deviations go in `server/porting/libraries.md`. Every task follows `server/PORTING.md` and ends with: `bun contract/src/run.ts --case libraries:` → no diffs, `cd server && bun test` → pass, `bunx tsc --noEmit -p server` and `-p contract` → clean, then its commit.

**Owns:** `server/src/routes/api/libraries.ts`, `server/src/areas/libraries.ts` (the `LibrariesArea` interface and factory), `server/src/services/libraries/**`, `server/src/services/queries/{library-items-book,library-items-podcast,library-item,library,series,author}-filters.ts` (`library-items-book-filters.ts` is created by S6 with the `series`/`authors` groups; A1 extends it), `server/test/libraries/**`, `contract/cases/libraries*.ts`, `contract/cases/pending/libraries.ts` (close every case in it or record why it stays), `contract/cases/pending/plan3/libraries.ts`.

**Produces for other areas:** none. (Item permission where-clauses, `getFilteredLibraryItems` for series/authors, `getLibraryItemsForSeries` and `getForAuthor` are S6; the filter-data cache is S4.)

## Inventory

Legacy: `routers/ApiRouter.js:69-98`, `controllers/LibraryController.js`, queries in `utils/queries/`.

| Route | Legacy handler | Task |
|---|---|---|
| `GET /^\/libraries/` (cache middleware, a route) | `ApiCacheManager.middleware` | A1.4 (only its `Allow`/OPTIONS effect; the cache itself stays a deviation) |
| `POST /libraries` | `create` | A1.4 |
| `GET /libraries` `?include=stats` | `findAll` (Plan 1) | A1.2 |
| `GET /libraries/:id` `?include=filterdata` | `findOne` (Plan 1) | A1.2 |
| `PATCH /libraries/:id` | `update` | A1.4 |
| `DELETE /libraries/:id` | `delete` | A1.4 |
| `GET /libraries/:id/items` | `getLibraryItems` | A1.1 |
| `DELETE /libraries/:id/issues` | `removeLibraryItemsWithIssues` | A1.4 |
| `GET /libraries/:id/episode-downloads` | `getEpisodeDownloadQueue` | A1.4 (`PodcastDownloadPort`) |
| `GET /libraries/:id/series` | `getAllSeriesForLibrary` | A1.3 |
| `GET /libraries/:id/series/:seriesId` | `getSeriesForLibrary` | A1.3 |
| `GET /libraries/:id/collections` | `getCollectionsForLibrary` | A5 (collections-feeds) |
| `GET /libraries/:id/playlists` | `getUserPlaylistsForLibrary` | A5 |
| `GET /libraries/:id/personalized` | `getUserPersonalizedShelves` | A1.3 |
| `GET /libraries/:id/filterdata` | `getLibraryFilterData` | A1.2 |
| `GET /libraries/:id/search` | `search` | A1.2 |
| `GET /libraries/:id/stats` | `stats` | A1.2 |
| `GET /libraries/:id/authors` | `getAuthors` | A1.3 |
| `GET /libraries/:id/narrators` | `getNarrators` | A1.3 |
| `PATCH /libraries/:id/narrators/:narratorId` | `updateNarrator` | A1.4 |
| `DELETE /libraries/:id/narrators/:narratorId` | `removeNarrator` | A1.4 |
| `GET /libraries/:id/matchall` | `matchAll` | A7 (metadata) |
| `POST /libraries/:id/scan` | `scan` | A1.4 (`LibraryScanPort`, blocked on Plan 3) |
| `GET /libraries/:id/recent-episodes` | `getRecentEpisodes` | A1.3 |
| `GET /libraries/:id/opml` | `getOPMLFile` | A6 (podcasts) |
| `POST /libraries/order` | `reorder` | A1.4 |
| `POST /libraries/:id/remove-metadata` | `removeAllMetadataFiles` | A1.4 |
| `GET /libraries/:id/podcast-titles` | `getPodcastTitles` | A1.4 |
| `GET /libraries/:id/download` | `downloadMultiple` | A1.4 |

Notes that apply to every task here:
- All routes but `create`, `findAll` and `reorder` run `requireLibraryAccess` (Plan 1, `http/permissions.ts`; S3 made it read `limit`/`page` through `qsQuery`), attached per route. It validates `limit`/`page` but does not hand coerced values on: handlers coerce again (deviation row `?limit=` / `?page=` in `server/porting/libraries.md`).
- Order inside `routes/api/libraries.ts` is legacy's (`POST /libraries/order` before `/:id` param routes where Hono would otherwise match `:id = 'order'`; check with a test).
- Query values legacy reads as arrays or objects use `qsQuery(c)` (S3).

### Task A1.1: Library item listing (`GET /libraries/:id/items`)

**Files:**
- Create: `server/src/services/queries/library-items-podcast-filters.ts`, `library-item-filters.ts`, `library-filters.ts` (only `decode` and what this task needs), `server/src/services/libraries/items.ts`, `server/test/libraries/items-query.test.ts`, `contract/cases/libraries-items.ts`
- Modify: `server/src/services/queries/library-items-book-filters.ts` (S6: add every other filter group and sort to `getFilteredLibraryItems`, keeping S6's signature and its `series`/`authors` behaviour), `server/src/routes/api/libraries.ts`, `server/src/areas/libraries.ts`

**Interfaces:**
- Consumes: S5 `LibraryItemService`, serializers; S6 `userPermissionBookWhere`, `userPermissionPodcastWhere`, `getFilteredLibraryItems` (extended here), `mediaProgressToOldJSON`; S7 `FeedCore` (for `include=rssfeed`).
- Produces: `getByFilterAndSort(library: LibraryWithFolders, user: AuthedUser, opts: ItemListOptions): Promise<{ libraryItems: unknown[]; count: number }>` with `ItemListOptions = { filterBy?: string; sortBy?: string; sortDesc: boolean; limit: number; offset: number; minified: boolean; collapseseries: boolean; include: string[] }` — legacy `libraryItemModel.getByFilterAndSort` + `libraryItemsBookFilters.getFilteredLibraryItems` (S6's function, all groups after this task) / podcast equivalent, `libraryHelpers.handleCollapseSubseries`, `libraryFilters.decode` (base64 filter values).

- [ ] **Step 1: Contract cases** `contract/cases/libraries-items.ts` (names `libraries: items …`), book and podcast library, actors `root user restricted guest tagged apikey anon`: no params; `limit=2&page=1`; every `sortBy` legacy accepts (`media.metadata.title`, `media.metadata.authorName`, `media.metadata.authorNameLF`, `media.metadata.publishedYear`, `addedAt`, `size`, `birthtimeMs`, `mtimeMs`, `media.duration`, `progress`, `random` excluded: nondeterministic) × `desc=0/1`; `filter=` for each group legacy decodes (`genres`, `tags`, `series`, `authors`, `narrators`, `progress.finished/in-progress/not-started`, `languages`, `publishers`, `missing.*`, `issues`, `ebooks`, `explicit`, `abridged`) with base64 values taken from the fixture; `collapseseries=1`; `minified=1`; `include=rssfeed,progress`; a malformed base64 filter; `limit=-1` (400).
- [ ] **Step 2: Unit tests** `items-query.test.ts`: `decode` of legacy-encoded values; collapse-series grouping on a fixture copy with two books in `Series A`; sort tie-breaking order equals legacy's SQL `ORDER BY` (read the legacy query and pin the secondary keys).
- [ ] **Step 3: Run** → FAIL. **Step 4: Implement** the queries with Drizzle; port each legacy `Sequelize.literal` as `sql\`…\`` with the same expression text (`COLLATE NOCASE`, `json_each`, the NOCASE/`unaccent` use where legacy relies on nunicode).
- [ ] **Step 5: Run** → PASS (standard verification). **Step 6: Commit** `feat(server): library item listing with legacy filters and sorts`

### Task A1.2: Filter data, stats, search, `include=stats|filterdata`

**Files:**
- Create: `server/src/services/libraries/stats.ts`, `server/src/services/queries/author-filters.ts`, `server/test/libraries/filter-data.test.ts`, `contract/cases/libraries-stats.ts`
- Modify: `library-filters.ts`, `library-items-book-filters.ts`, `library-items-podcast-filters.ts`, `library-item-filters.ts` (from A1.1; `library-items-book-filters.ts` from S6, extended by A1.1), `routes/api/libraries.ts`, `contract/cases/pending/libraries.ts` (move `include=stats`, `include=filterdata` into `libraries-stats.ts`)

**Interfaces:**
- Consumes: S4 `FilterDataCache` (`deps.filterData`); A1.1 queries.
- Produces: `getFilterData(mediaType: 'book' | 'podcast', libraryId: string): Promise<LibraryFilterData>` (legacy `libraryFilters.getFilterData`, including the 30-minute cache in `deps.filterData` and the incremental reload using `loadedAt`), `getBookLibraryStats`, `getPodcastLibraryStats`, `search(library, user, query: string, limit: number)` (legacy `libraryItemFilters.search`), library `stats` payload (`LibraryController.stats`).

- [ ] **Step 1: Contract cases**: `GET /libraries?include=stats` and `/libraries/:id?include=filterdata` per actor; `/filterdata` per library and actor (incl. `tagged`); `/stats` per library; `/search?q=` with a title, an author, a narrator, a series name, a tag, `ö`/`o` accent folding (needs `NUSQLITE3_PATH`), `limit=1`, missing `q` (400).
- [ ] **Step 2: Unit test** `filter-data.test.ts`: second call within 30 min returns the cached object (same reference) unless a mutator ran; after `loadedAt` + 30 min the reload merges like legacy.
- [ ] **Step 3: Run** → FAIL. **Step 4: Implement.** **Step 5: Run** → PASS. **Step 6: Commit** `feat(server): library filter data, stats and search`

### Task A1.3: Personalized shelves, series, authors, narrators, recent episodes

**Files:**
- Create: `server/src/services/libraries/personalized.ts`, `server/src/services/queries/series-filters.ts`, `server/test/libraries/personalized.test.ts`, `contract/cases/libraries-shelves.ts`
- Modify: `routes/api/libraries.ts`, `library-items-book-filters.ts`, `library-items-podcast-filters.ts`

**Interfaces:**
- Consumes: S5 `seriesToOldJSONExpanded`, `authorToOldJSONExpanded`; S6 `getLibraryItemsForSeries`; S7 `FeedCore.findFeedForEntityId`.
- Produces: `getPersonalizedShelves(library, user, limit: number): Promise<unknown[]>` (legacy `libraryItemModel.getPersonalizedShelves`: shelf ids, order and labels exactly; `continue-listening`, `continue-reading`, `continue-series`, `recently-added`, `recent-series`, `discover` (random: compare only shape, see step 1), `listen-again`, `read-again`, `newest-authors`, `newest-episodes`, `episodes-recently-added`), `getFilteredSeries`, `getRecentEpisodes`.

- [ ] **Step 1: Contract cases**: `/personalized` per library × actor (`user` has progress, bookmarks and a finished episode from S2; `tagged`); `discover` is random in legacy: the case uses `allow` on the `discover` shelf's `entities` with reason "ORDER BY RANDOM()" and a unit test pins its size and membership; `/series` with `sort`, `desc`, `filter`, `limit/page`, `include=rssfeed`; `/series/:seriesId` (own library, other library → 404, `tagged` with no accessible books → 404); `/authors` as admin (shows 0-book authors) vs user; `/narrators`; `/recent-episodes` on the podcast library and on the book library (404).
- [ ] **Step 2: Unit test** `personalized.test.ts`: shelf list for `user` equals the legacy-captured list (ids and entity ids), `hideFromContinueListening` respected, `discover` size ≤ limit and members are accessible items.
- [ ] **Step 3: Run** → FAIL. **Step 4: Implement.** **Step 5: Run** → PASS. **Step 6: Commit** `feat(server): personalized shelves, series, authors, narrators, recent episodes`

### Task A1.4: Library writes, zip download, scan, OPTIONS parity

**Files:**
- Create: `server/src/services/libraries/writes.ts`, `server/test/libraries/writes.test.ts`, `contract/cases/libraries-writes.ts`, `contract/cases/pending/plan3/libraries.ts`
- Modify: `routes/api/libraries.ts`, `server/src/services/libraries.ts` (Plan 1 service), `contract/cases/pending/libraries.ts`, `server/porting/libraries.md`

**Interfaces:**
- Consumes: ports `realtime`, `watcher`, `cron`, `scan` (`scan.scan(library, force): Promise<void>`: answer 200, then await it, `await deps.filterData.resetLibraryIssuesFilterData(id)` and log `[LibraryController] Scan complete`, `LibraryController.js:1273-1279`), `podcastDownloads` (`getDownloadQueueDetails(libraryId)`); `deps.areas.items.handleDeleteLibraryItem` / `checkRemoveEmptySeries` / `checkRemoveAuthorsWithNoBooks` (A2, request time); `FeedCore.closeFeedForEntityId`; S3 `zipResponse`; S5 `saveMetadataFile` not needed here.
- Produces: nothing for other areas.

- [ ] **Step 1: Contract cases** (`mutates: true`, `dbTables` listed per case, related cases share a `pairGroup`): `POST /libraries` (admin ok; user 403; bad body 400; missing folder path creates it; `files` checks nothing on media), `PATCH /libraries/:id` (rename, settings, add folder, remove folder → items under it removed: `dbTables: ['libraryItems','books','bookAuthors','bookSeries','authors','series']`), `DELETE /libraries/:id` (admin; user 403), `POST /libraries/order`, `DELETE /:id/issues` (fixture copy has no issues: 200 with nothing removed; legacy has no API to mark an item missing, so the removal path is the step 3 unit test), `PATCH/DELETE /:id/narrators/:narratorId` (base64 narrator id; `canUpdate` 403 for guest), `POST /:id/remove-metadata` (admin; `files` checks `metadata.json` removed in each item folder), `GET /:id/podcast-titles` (admin, user 403), `GET /:id/download?ids=<a>,<b>` (zip bytes; `canDownload` 403; `tagged` with a hidden id 403; no ids 400; unknown ids 404), `GET /:id/episode-downloads` (empty queue in both), `POST /:id/scan` as user (403; the admin success case goes in `pending/plan3/libraries.ts`).
- [ ] **Step 2: Pending sweep**: register the OPTIONS cases from `pending/libraries.ts` now that the write routes exist, and add the `GET /^\/libraries/` passthrough route so `OPTIONS /api/libraries/<id>/nope` answers 200 `Allow: GET,HEAD` like legacy without changing GET responses; move the `limit[] array form` case into `libraries-writes.ts` (S3 made `requireLibraryAccess` answer `limit[]=-1` with legacy's 400 through `qsQuery`; no change to `http/permissions.ts` here). The mixed-case case stays pending: the R22 deviation stands (row already in `server/porting/libraries.md`).
- [ ] **Step 3: Unit tests** `writes.test.ts` with recording ports: `create` emits `library_added` only to users who can access it and calls `watcher.addLibrary`; `update` calls `cron.updateLibraryScanCron` and `watcher.updateLibrary`; `delete` emits `library_removed` and per-item `item_removed`, removes collections of the library and nulls `playbackSessions.libraryId` like legacy; `removeLibraryItemsWithIssues` on a fixture DB copy where `Book 1`'s `libraryItems.isMissing` is set to 1 directly in SQL calls `deps.areas.items.handleDeleteLibraryItem` (a fake `ItemsArea`) once with `Book 1`'s id, its book id and the library id, leaves the other items, then calls `checkRemoveAuthorsWithNoBooks` with `Book 1`'s author ids and `checkRemoveEmptySeries` with its series ids, and sets the library's filter-data `numIssues` to 0 (legacy `LibraryController.js:652-735`).
- [ ] **Step 4: Run** → FAIL. **Step 5: Implement.** **Step 6: Run** → PASS. **Step 7: Commit** `feat(server): library writes, multi-item zip, scan port, OPTIONS parity`
