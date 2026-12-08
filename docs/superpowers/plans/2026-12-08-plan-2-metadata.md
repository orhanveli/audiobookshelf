# Plan 2 · A7 Search, metadata providers, matching

> Part of Plan 2. Read the index first: `docs/superpowers/plans/2026-12-08-plan-2-backend-api-areas.md` (Global Constraints, Review Focus, the Plan 3 seam, branches and merging), then the Interfaces blocks of the shared tasks in `2026-12-08-plan-2-shared.md` (S1–S7, referred to below by number). Branch `modernize/p2-metadata`. Deviations go in `server/porting/metadata.md`. Every task follows `server/PORTING.md` and ends with: `bun contract/src/run.ts --case <prefix>` for its prefixes (`search:`, `providers:`, `match:`) → no diffs, `cd server && bun test` → pass, `bunx tsc --noEmit -p server` and `-p contract` → clean, then its commit.

**Owns:** `server/src/routes/api/metadata.ts`, `server/src/areas/metadata.ts`, `server/src/services/metadata/**` (providers, finders, quick match), `server/test/metadata/**` (with `server/test/fixtures/providers/**` recorded responses), `contract/cases/{search,providers,match}*.ts`, `contract/stubs/metadata.ts` (a custom metadata provider implementing `legacy/custom-metadata-provider-specification.yaml`, keys under `/metadata/`, so the provider URL is `{{stubOrigin}}/metadata`), `server/src/serializers/custom-metadata-provider.ts`, `contract/cases/pending/metadata-needs-podcasts.ts`.

**Produces for other areas** (`MetadataArea`):
- `quickMatchPodcastEpisodes(item: LibraryItemExpanded, options: { overrideDetails?: boolean }): Promise<number>` (legacy `Scanner.quickMatchPodcastEpisodes`, `scanner/Scanner.js:384`). Used by A6.
- `matchLibraryItems(library: LibraryWithFolders): Promise<void>` (legacy `Scanner.matchLibraryItems`, `:497`). Plan 3's scanner may call it; A7 owns its route.

## Inventory

Legacy: `routers/ApiRouter.js:91, 106, 117, 221, 291-296, 324-326`, `controllers/SearchController.js`, `CustomMetadataProviderController.js`, `LibraryItemController.match/batchQuickMatch`, `AuthorController.match`, `LibraryController.matchAll`, `finders/{BookFinder,AuthorFinder,PodcastFinder}.js`, `providers/*.js`, `scanner/Scanner.js:37-571`.

| Route | Legacy handler | Task |
|---|---|---|
| `GET /api/search/covers` | `SearchController.findCovers` | A7.1 |
| `GET /api/search/books` | `findBooks` | A7.1 |
| `GET /api/search/podcast` | `findPodcasts` | A7.1 |
| `GET /api/search/authors` | `findAuthor` | A7.1 |
| `GET /api/search/chapters` | `findChapters` | A7.1 |
| `GET /api/search/providers` | `getAllProviders` | A7.2 |
| `GET /api/custom-metadata-providers` | `CustomMetadataProviderController.getAll` | A7.2 |
| `POST /api/custom-metadata-providers` | `create` | A7.2 |
| `DELETE /api/custom-metadata-providers/:id` | `delete` | A7.2 |
| `POST /api/items/:id/match` | `LibraryItemController.match` | A7.3 |
| `POST /api/items/batch/quickmatch` | `batchQuickMatch` | A7.3 |
| `POST /api/authors/:id/match` | `AuthorController.match` | A7.3 |
| `GET /api/libraries/:id/matchall` | `LibraryController.matchAll` | A7.3 |
| `POST /api/podcasts/:id/match-episodes` | `PodcastController.quickMatchEpisodes` | A6 (calls A7's `quickMatchPodcastEpisodes`) |

Outbound calls: built-in providers call fixed public hosts with plain `fetch` (legacy does not guard them: each call site gets the legacy reference comment); the custom provider URL is unguarded in legacy (`providers/CustomProviderAdapter.js:57-58`) and stays so by owner decision 1 (index, "Owner decisions (were open questions)"; see also "Spec notes"); cover and author image downloads go through A2 (`uploadCoverFromUrl`, `saveAuthorImage`), which use `safeFetch`.

Testing built-in providers: the contract suite cannot reach the internet reliably, so every provider module takes an injected `fetch` (`type Fetch = typeof fetch`) and is unit-tested against recorded responses. Record them once with `server/test/metadata/record.ts` (calls the real hosts, writes `server/test/fixtures/providers/<provider>/<case>.json|html`), commit them, and compare the module's output with legacy's output for the same recorded input (run the legacy provider with axios mocked to serve the recording; the script does both). The contract suite covers search through the custom provider stub.

### Task A7.1: Providers, finders and search routes

**Files:**
- Create: `server/src/services/metadata/providers/{audible,audiobook-covers,audnexus,custom-provider-adapter,dr,fantlab,google-books,itunes,kitapyurdu,music-brainz,open-library,storytel}.ts`, `server/src/services/metadata/{book-finder,author-finder,podcast-finder}.ts`, `server/test/metadata/record.ts`, `server/test/metadata/providers.test.ts`, `server/test/metadata/book-finder.test.ts`, `server/test/fixtures/providers/**`, `contract/stubs/metadata.ts`, `contract/cases/search.ts`
- Modify: `routes/api/metadata.ts`, `areas/metadata.ts` (no manifest edits: `p-throttle@4.1.1` is installed by S3; no legacy provider requires `htmlparser2`, which only `utils/parsers/parseOPML.js` uses, so the scrapers port whatever their legacy files use without a new dependency)

**Interfaces:**
- Produces: `class BookFinder { providers: string[]; search(libraryItem: LibraryItemExpanded | null, provider: string, title: string, author: string, isbn?: string, asin?: string, options?: { titleDistance?: number; authorDistance?: number; maxFuzzySearches?: number }): Promise<unknown[]>; findCovers(provider: string, title: string, author: string, options?): Promise<string[]>; findChapters(asin: string, region: string): Promise<unknown> }` (legacy `finders/BookFinder.js`, same fuzzy cleaning, candidate ordering and provider list), `AuthorFinder.findAuthorByName(name, region?)`, `PodcastFinder.search(term, options)`; Audnexus keeps legacy's request throttle (`p-throttle@4.1.1`, installed by S3, with the settings in `providers/Audnexus.js`).

- [ ] **Step 1: Record** provider responses for one title/author per provider (and the empty-result case) with `record.ts`; commit them.
- [ ] **Step 2: Unit tests**: per provider, output for each recording equals legacy's output for the same recording (key order included); `BookFinder.search` across `google` with fuzzy fallbacks (`maxFuzzySearches`) issues the same sequence of queries as legacy (assert the injected fetch's URL list); `findChapters` with an invalid ASIN → `{ error }` 200 path.
- [ ] **Step 3: Contract cases** (`setup` creates a custom provider at `{{stubOrigin}}/metadata`): `GET /search/books?provider=<custom id>&title=…&author=…` (results from the stub), missing `title` (400), unknown provider (legacy's answer); `GET /search/covers?provider=<custom id>&title=…`; `GET /search/podcast` with no `term` (400); `GET /search/authors` with no `q` (400); `GET /search/chapters` with a malformed ASIN (200 `{ error }`) and a bad region (200 `{ error }`).
- [ ] **Step 4: Run** → FAIL. **Step 5: Implement.** **Step 6: Run** → PASS. **Step 7: Commit** `feat(server): metadata providers, finders and search routes`

### Task A7.2: Custom metadata providers and the provider list

**Files:**
- Create: `server/src/services/metadata/custom-providers.ts`, `server/src/serializers/custom-metadata-provider.ts`, `server/test/metadata/custom-providers.test.ts`, `contract/cases/providers.ts`
- Modify: `routes/api/metadata.ts`

**Interfaces:**
- Consumes: `ports.realtime.emitter`.
- Produces: `getAllProviders(): Promise<unknown>` (legacy `SearchController.js:236-260` payload: `books`, `booksCovers`, `podcasts`, with custom providers merged in that order).

- [ ] **Step 1: Contract cases**: `GET /search/providers` per actor (fixture has one custom provider); `GET /custom-metadata-providers` (admin; user 403); `POST` (`mutates`, `dbTables: ['customMetadataProviders']`; bad URL 400 via legacy `validateUrl`; missing name 400); `DELETE /:id` (unknown 404; a library whose `metadataPrecedence`/provider setting points at it falls back like legacy: `dbTables` adds `libraries`).
- [ ] **Step 2: Unit test**: create emits `custom_metadata_provider_added`, delete `custom_metadata_provider_removed`, both to everyone.
- [ ] **Step 3: Run** → FAIL. **Step 4: Implement.** **Step 5: Run** → PASS. **Step 6: Commit** `feat(server): custom metadata providers`

### Task A7.3: Quick match, item/author match, match all

**Files:**
- Create: `server/src/services/metadata/quick-match.ts`, `server/test/metadata/quick-match.test.ts`, `contract/cases/match.ts`
- Modify: `routes/api/metadata.ts`, `areas/metadata.ts`

**Interfaces:**
- Consumes: A7.1 finders; S5 `saveMetadataFile`, serializers; S6 `requireLibraryItem` (per route on `/items/:id/match`); A2 `deps.areas.items.uploadCoverFromUrl`, `saveAuthorImage`, `purgeImageCache` (request time); A6 `getPodcastFeed(feedUrl, deps.config, …)`, `findMatchingEpisodesInFeed` (import from `server/src/lib/podcast-feed.ts`; if A6 has not merged, keep the podcast-episode match tests on a fake and the case in `pending/metadata-needs-podcasts.ts`); `ports.tasks.createAndAddTask`, `ports.realtime`.
- Produces: `quickMatchLibraryItem(item, options): Promise<{ updated: boolean; libraryItem?: unknown; warning?: string }>` (`Scanner.js:37-383`), `quickMatchPodcastEpisodes`, `matchLibraryItems` (top).

- [ ] **Step 1: Unit tests** (finders faked to return a fixed match): `quickMatchLibraryItem` on `Book Solo` with `overrideDefaults`/`overrideCover`/`overrideDetails` combinations produces the same DB changes and `item_updated`/`author_added`/`series_added` emits as legacy for the same match data (capture legacy's resulting rows with the same fake match into `server/test/fixtures/quick-match-*.json`); `matchLibraryItems` creates a `library-match-all` task, processes items in legacy's chunk size and finishes the task; `batchQuickMatch` emits `batch_quickmatch_complete` to the user with legacy's payload.
- [ ] **Step 2: Contract cases** (the `setup` creates a custom provider at `{{stubOrigin}}/metadata` and sets the fixture book library's provider to it, so matching hits the stub): `POST /items/:id/match` (`mutates`, `dbTables: ['books','authors','bookAuthors','series','bookSeries']`, `files` on `metadata.json`; `guest` 403; `tagged` hidden item 403); `POST /items/batch/quickmatch` (admin 200 immediately; user 403; empty 400); `POST /authors/:id/match` only on its permission paths (`guest` 403, unknown author 404): AuthorFinder calls Audnexus, a fixed public host, so its success path is a unit test on recorded responses; `GET /libraries/:id/matchall` (admin 200; user 403).
- [ ] **Step 3: Run** → FAIL. **Step 4: Implement.** **Step 5: Run** → PASS. **Step 6: Commit** `feat(server): quick match, item and author match, match all`
