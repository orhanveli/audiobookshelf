# Plan 4 — Library and items (Tasks 4–8)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

Index, Global Constraints, Review Focus and the **Area task template** (steps 1–8 every task here follows): `docs/superpowers/plans/2026-12-08-plan-4-react-frontend.md`. Shared interfaces: `2026-12-08-plan-4-foundation.md` (Task 1) and `2026-12-08-plan-4-ui-kit-and-shell.md` (Tasks 2–3). Tasks 4–7 are wave B (parallel); Task 8 is wave C (after Tasks 4 and 5 merge).

Below, "Legacy" lists the files to port (paths under `legacy/client/`), "Owns" the files the task creates or overwrites (paths under `client/src/`; the route files of a task's pages are its own too, for `beforeLoad` redirects and `validateSearch`), and "Tests" the assertions step 2 of the template writes. Every component keeps its legacy name and the props of its legacy file (camelCased, `v-model` → `value`/`onChange` or `open`/`onOpenChange`).

---

### Task 4: Bookshelf, cards, toolbar, home shelves (TanStack Virtual)

**Legacy:** `components/app/{LazyBookshelf,BookShelfCategorized,BookShelfRow,BookShelfToolbar}.vue`, `mixins/bookshelfCardsHelpers.js`, `components/cards/{LazyBookCard,LazySeriesCard,LazyCollectionCard,LazyPlaylistCard,AuthorCard,NarratorCard,GroupCard}.vue`, `components/widgets/{MoreMenu,ItemSlider,CoverSizeWidget}.vue`, `components/controls/{LibraryFilterSelect,LibrarySortSelect,SortSelect,FilterSelect}.vue`, `components/modals/BatchQuickMatchModel.vue`, `components/stats/PreviewIcons.vue`, pages `library/_library/{index,search,narrators,stats}.vue`, `library/_library/bookshelf/_id.vue`, `library/_library/series/_id.vue`, `cypress/tests/components/cards/*.cy.js`.

**Owns:** `components/app/{LazyBookshelf,BookShelfCategorized,BookShelfRow,BookShelfToolbar}.tsx` (`BookShelfToolbar` is a stub; keep its frozen props), `components/cards/{LazyBookCard,LazySeriesCard,LazyCollectionCard,LazyPlaylistCard,AuthorCard,NarratorCard,GroupCard}.tsx`, `components/widgets/{MoreMenu,ItemSlider,CoverSizeWidget}.tsx`, `components/controls/{LibraryFilterSelect,LibrarySortSelect,SortSelect,FilterSelect}.tsx` (`SortSelect`, `FilterSelect` are stubs; keep their frozen props), `components/modals/BatchQuickMatchModel.tsx` (stub), `components/stats/PreviewIcons.tsx`, `lib/bookshelf-layout.ts`, `api/bookshelf.ts`, pages `library/$library/{index,search,narrators,stats}.tsx`, `library/$library/bookshelf/$id.tsx`, `library/$library/series/$id.tsx` (and their route files' `beforeLoad`/`validateSearch`; `ensureLibrary` already runs in Task 3's `library/$library/route.tsx`), `client/scripts/parity/{routes/bookshelf.ts,large-library.ts}`.

**Interfaces:**
- Consumes: Task 1 (`qk.libraryEntities`, `qk.personalized`, `useUserSettings`, `sizeMultiplier`, `useUiStore` selection and scroll data, `bus 'play-item'`, `openGlobalModal`, `openReader`, `useSocketEvent`, `encode`), Task 2 (covers, `Tooltip`, `Icon`, `ContextMenuDropdown`), Task 3 (route tree, Appbar selection bar).
- Produces (through Task 3's frozen stubs, wave B): `BookShelfToolbar` (Task 11's podcast pages), `FilterSelect`, `SortSelect` (Task 5's `LazyEpisodesTable`), with their legacy props.
- Produces (Task 8 uses them): `AuthorCard({ author: Author; width?: number; height?: number; sizeMultiplier?: number; nameBelow?: boolean; onEdit?(a: Author): void })`, `ItemSlider({ title: string; items: unknown[]; type: 'book' | 'series' | 'authors' | 'narrators' | 'episode'; continueListeningShelf?: boolean; height?: number })`, `LazyBookCard`, `LazySeriesCard` with legacy props.
- Produces: `computeShelfLayout(i: { bookshelfWidth: number; viewportHeight: number; cardWidth: number; cardHeight: number; sizeMultiplier: number; isDetailView: boolean }): { totalEntityCardWidth: number; shelfPadding: number; entitiesPerShelf: number; shelfHeight: number; shelvesPerPage: number; booksPerFetch: number; marginLeft: number }` — the legacy formulas (`totalEntityCardWidth = cardWidth + 24*m`, padding `32*m` under 640 px else `64*m`, `entitiesPerShelf = max(1, floor((w - padding) / totalEntityCardWidth))`, `shelfHeight = cardHeight + (16 + (detail ? 0 : 24))*m`, `shelvesPerPage = ceil(viewportHeight / shelfHeight) + 2`, `booksPerFetch = entitiesPerShelf * shelvesPerPage`, centred margin).
- Produces: `buildBookshelfQuery(entity: BookshelfEntity, settings: UserSettings, opts: { seriesId?: string; isPodcast: boolean }): string` — legacy `buildSearchParams` exactly (`items`, `series`, `series-books`, `authors`, `collections`, `playlists`, `search`).

**Design decisions:**
- One virtual row = one shelf (`useVirtualizer` over `ceil(total / entitiesPerShelf)` rows, `estimateSize = shelfHeight`, overscan 2). Cards inside a row are absolutely positioned like legacy (`translate3d`). No imperative mounting.
- Card size is measured the legacy way: render one hidden dummy card, read `ResizeObserver` `borderBoxSize`, then compute the layout. Pages are fetched with `queryClient.fetchQuery(qk.libraryEntities(libraryId, entity, { query, page, limit }))` keyed per page, so a page is never requested twice; the first page allocates `total`.
- The scroll handler keeps legacy's throttle (debounce 25 ms when scrolling faster than 5 px/ms) and the 500 ms post-scroll work; query params are mirrored to the URL with `history.replaceState` like legacy.

**Tests:**
- `bookshelf-layout.test.ts`: `computeShelfLayout` for desktop (1440×900 viewport, multiplier 1, card 120×192: legacy `LazyBookCard` cover height = `height` prop default 192 × `sizeMultiplier`, width = 192 / `bookCoverAspectRatio` 1.6 = 120; the detail view's extra text height is measured, so the test feeds the same 120×192 to both views and checks the 24 px divider difference; plus square covers 192×192) and mobile widths, standard vs detail view — expected numbers computed with legacy formulas and written in the test; resize changes `booksPerFetch`.
- `bookshelf-query.test.ts`: `buildBookshelfQuery` strings for each entity, `filterBy: 'all'` omitted, `collapseseries=1` only for books with `collapseSeries`, `series-books` filter `series.<encoded id>`.
- `LazyBookshelf.test.tsx` (MSW, mocked `ResizeObserver` and element sizes): two scroll events covering page 0 → one request for page 0; scrolling to the end requests each page once with `limit=<booksPerFetch>&page=<n>&minified=1&include=rssfeed,numEpisodesIncomplete,share`; changing the sort resets and refetches page 0; socket `item_added` resets; shift-click selects the range; Back to the page restores `scrollTop` from `lastBookshelfScrollData` (Review Focus 4).
- Every assertion in `cypress/tests/components/cards/{LazyBookCard,LazySeriesCard,AuthorCard,NarratorCard,ItemSlider}.cy.js` as a Vitest test of the same component (index's template step 2).
- `BookShelfCategorized.test.tsx`: `GET /api/libraries/:id/personalized?include=rssfeed,numEpisodesIncomplete,share` with `&limit=15` at ≥ 3240 px, `&limit=12` at ≥ 2880 px, none below; DETAIL home view renders `ItemSlider`s; search page builds shelves from `/search?q=`.
- `narrators.test.tsx`: rename `PATCH …/narrators/:id`, delete `DELETE …/narrators/:id` after confirm.

**Parity routes** (`routes/bookshelf.ts`): home, bookshelf items (standard and DETAIL views), series, collections, playlists, authors tabs, series detail, search `q=`, narrators, library stats, filter menu open, sort menu open, a card hover state and its more-menu open, batch selection with 2 items; actors `root` and `restricted`.

**Large-library check** (`large-library.ts` + extra template step): generate 2,000 book folders by copying one fixture mp3 into `Author <n>/Book <n>/`, create a library on the legacy server and scan it. Then, at desktop and mobile viewports, a Playwright script scrolls the bookshelf top to bottom in 20 steps in both apps and records: number of `/items?` requests, sum of `longtask` durations (PerformanceObserver), `performance.memory.usedJSHeapSize` at the end. Pass: same request count as legacy; long-task total and heap ≤ legacy × 1.2. Put the numbers in the task report.

- [ ] Run the area template steps 1–8, plus the large-library check before step 8. Commit `feat(client): bookshelf, cards and library pages`.

---

### Task 5: Item page, item tables, episodes table, share/RSS/raw-cover modals

**Legacy:** `pages/item/_id/index.vue`, `components/content/LibraryItemDetails.vue`, `components/tables/{TracksTable,AudioTracksTableRow,ChaptersTable,LibraryFilesTable,LibraryFilesTableRow,EbookFilesTable,EbookFilesTableRow}.vue`, `components/tables/podcast/{LazyEpisodesTable,LazyEpisodeRow}.vue`, `components/modals/{AudioFileDataModal,ShareModal,RawCoverPreviewModal}.vue`, `components/modals/rssfeed/OpenCloseModal.vue`, `components/widgets/RssFeedMetadataBuilder.vue`.

**Owns:** `pages/item/$id/index.tsx` (and its route file), `components/content/LibraryItemDetails.tsx`, the tables above under `components/tables/` (`ChaptersTable`, `LibraryFilesTable` are stubs; keep their frozen props), `components/modals/{AudioFileDataModal,ShareModal,RawCoverPreviewModal}.tsx` (two are stubs), `components/modals/rssfeed/OpenCloseModal.tsx` (stub), `components/widgets/RssFeedMetadataBuilder.tsx`, `api/item-page.ts`, `client/scripts/parity/routes/item.ts`.

**Interfaces:**
- Consumes: Task 1 (`useLibraryItem`, `qk.item`, `bus 'play-item'`/`'playback-seek'`, `openGlobalModal('editItem' | 'share' | 'rssFeed' | 'rawCover' | 'editEpisode' | 'viewEpisode')`, `openReader`, `usePlayerStore` selectors, permissions), Task 3 stubs `BookmarksModal` (Task 9), `EpisodeFeed`, `PodcastTypeIndicator`, `podcast/RemoveEpisode` (Task 11), `FilterSelect`, `SortSelect` (Task 4) — imported, not implemented here; Task 3's global `item_updated` handler.
- Produces (through Task 3's frozen stubs, wave B; Task 6's Chapters and Files tabs use them): `ChaptersTable`, `LibraryFilesTable` (with its `AudioFileDataModal`), with their legacy props.

**Design decisions:** `LazyEpisodesTable` rows are virtualised with TanStack Virtual (fixed row height measured like legacy), replacing `Vue.extend` row mounting; filter/sort/selection behaviour from legacy; episode ids go to `setEpisodeTableEpisodeIds`. Of the page's 9 socket listeners, `item_updated` is not ported here: Task 3's global handler already writes the item into every `['items', id, …]` query, including this page's. The other 8 (`rss_feed_open`/`_closed`, `share_open`/`_closed`, `episode_download_queued`/`_started`/`_finished`/`_queue_cleared`) become `useSocketEvent` calls on the page.

**Tests:**
- Play (book, with queue built like legacy from the series) → `bus 'play-item'` with the legacy payload; play button shows "Playing"/pause when `isMediaStreaming`.
- Mark finished toggles → `PATCH /api/me/progress/:id { isFinished: !current }`; discard progress → `DELETE /api/me/progress/:progressId` after confirm.
- Delete item (hard toggle) → `DELETE /api/items/:id?hard=1` after confirm, navigates to the library.
- Send ebook to device → confirm with `MessageConfirmSendEbookToDevice`, then `POST /api/emails/send-ebook-to-device` with the legacy payload (`index.vue` `sendToDevice`).
- Podcast: "find episodes" → `POST /api/podcasts/feed { rssFeed }` then opens `EpisodeFeed` with the result; `GET /api/podcasts/:id/clear-queue` on clear.
- Episodes table: filter, sort and search narrow the rows like legacy; selecting rows shows the batch bar; 500 episodes render ≤ 30 row elements.
- RSS modal: open → `POST /api/feeds/<entityType>/<entityId>/open` with the legacy body (read `rssfeed/OpenCloseModal.vue`), close → `POST /api/feeds/:id/close`.
- Share modal: create → `POST /api/share/mediaitem`, delete → `DELETE /api/share/mediaitem/:id`, bodies from `ShareModal.vue`; copy link uses `copyToClipboard`.
- Socket `item_updated` for this id (through Task 3's global handler, no page listener) re-renders the title.

**Parity routes:** book with progress, book without cover, ebook-only book, podcast item (episodes table, filter open), each table expanded, share modal, RSS modal, raw cover modal, audio file data modal; actors `root`, `user`, `guest` (permission-hidden buttons).

- [ ] Run the area template steps 1–8. Commit `feat(client): item page, tables and item modals`.

---

### Task 6: Item edit modal and its tabs

**Legacy:** `components/modals/item/EditModal.vue` and `components/modals/item/tabs/{Details,Cover,Chapters,Files,Match,Episodes,Schedule,Tools}.vue`, `components/widgets/{BookDetailsEdit,PodcastDetailsEdit,SeriesInputWidget}.vue`, `components/modals/EditSeriesInputInnerModal.vue`, `components/cards/BookMatchCard.vue`.

**Owns:** `components/modals/item/EditModal.tsx` (stub), `components/modals/item/tabs/*.tsx`, `components/widgets/{BookDetailsEdit,PodcastDetailsEdit,SeriesInputWidget}.tsx`, `components/modals/EditSeriesInputInnerModal.tsx`, `components/cards/BookMatchCard.tsx`, `api/item-edit.ts`, `client/scripts/parity/routes/item-edit.ts`.

**Interfaces:**
- Consumes: Task 1 (`useUiStore().modals.editItem`, `bookshelfBookIds` for prev/next, `useSearchProviders`, `qk.item`), Task 2 (`MultiSelect`, `MultiSelectQueryInput`, `TextInputWithLabel`, `CronExpressionBuilder`, `RichTextEditor`), Task 3 stubs `ChaptersTable`, `LibraryFilesTable` (Task 5) for the Chapters and Files tabs. Uses Task 1's `useLibraryItem`.
- Produces (Task 14 uses them): `BookDetailsEdit({ libraryItem: LibraryItem; onChange?(e: { libraryItemId: string; hasChanges: boolean }): void; onSubmit?(): void })` with an imperative handle `BookDetailsEditHandle { getDetails(): { updatePayload: unknown; hasChanges: boolean }; getTitleAndAuthorName(): { title: string; author: string }; mapBatchDetails(details: Partial<BookDetailsForm>, mapType?: 'overwrite' | 'append'): void }` matching the legacy `$refs` methods (`getDetails` and `mapBatchDetails` from `batch/index.vue:381,435`, `getTitleAndAuthorName` from `tabs/Details.vue:91`; legacy has no `check()`); `PodcastDetailsEdit` the same shape. The worker checks each return type against the legacy method before merge.

**Tests:**
- Tab order and visibility per media type and permission like legacy; `openGlobalModal({ kind: 'editItem', libraryItem, tab: 'match' })` opens on Match.
- Details save → `PATCH /api/items/:id/media` with the payload `BookDetailsEdit.getDetails()` builds in legacy (only changed fields); no changes → legacy's info toast; quick match → `POST /api/items/:id/match`; rescan → `GET /api/items/:id/scan` (method as in `Details.vue`).
- Prev/next arrows and `modal-hotkey` ArrowLeft/ArrowRight move through `bookshelfBookIds`, fetching `GET /api/items/:id?expanded=1`.
- Cover: set from URL, upload (`FormData`) and remove all go to `/api/items/:id/cover` with the methods and bodies of `tabs/Cover.vue`; the cover search list behaves like legacy.
- Match: provider list from `useSearchProviders` (incl. custom providers such as Storytel, D&R, Kitapyurdu), search → `GET /api/search/<books|podcast>?<query>` built exactly as `Match.vue`, picking fields and Apply → `PATCH /api/items/:id/media` with only the selected fields (legacy rules for authors, series, `isbn`/`asin`).
- Schedule (podcast): cron + auto-download → `PATCH /api/items/:id/media` with the `Schedule.vue` body.
- Episodes (podcast): check new → `GET /api/podcasts/:id/checknew?limit=<max>`; episode edits → `PATCH /api/items/:id/media`.
- Tools: buttons route to `/audiobook/:id/manage?tool=<legacy values>`; quick-embed → `POST /api/tools/item/:id/embed-metadata`.
- Socket `item_updated` for the open item refreshes the form unless dirty (legacy behaviour).

**Parity routes:** edit modal open on each tab for a book and for the podcast (Episodes, Schedule), match results list, series inner modal; actor `root`.

- [ ] Run the area template steps 1–8. Commit `feat(client): item edit modal and tabs`.

---

### Task 7: Audiobook tools pages (chapters, track order, manage)

**Legacy:** `pages/audiobook/_id/{chapters,edit,manage}.vue`, `components/widgets/EncoderOptionsCard.vue`.

**Owns:** `pages/audiobook/$id/{chapters,edit,manage}.tsx` (and their route files: legacy `asyncData` redirects in `beforeLoad`, `manage` `tool` search), `components/widgets/EncoderOptionsCard.tsx`, `client/scripts/parity/routes/audiobook-tools.ts`.

**Interfaces:** Consumes Task 1 (`qk.tasks`, `useTaskProgress`, `bus 'play-item'`/`'playback-seek'`), Task 2 (`TimePicker`, `Dropdown`, `Checkbox`), Task 1 (`useLibraryItem`). `@dnd-kit/sortable` replaces `vuedraggable` in `edit`. Produces nothing shared.

**Tests:**
- Chapters: add/remove/shift chapters, "set from tracks", ASIN lookup → `GET /api/search/chapters?asin=&region=`, apply lookup with offset, save → `POST /api/items/:id/chapters { chapters }` (legacy shape, ids renumbered); invalid (start after next) blocks save with the legacy message; play chapter → `bus 'play-item'` with `startTime`.
- Track order (`edit`): reorder by keyboard drag (dnd-kit keyboard sensor), sort by filename/track number, exclude toggle, save → `PATCH /api/items/:id/tracks` with the `edit.vue` body.
- Manage: `?tool=` selects the tool like legacy; start → `POST /api/tools/item/:id/encode-m4b?<query built like manage.vue>`; cancel → `DELETE /api/tools/item/:id/encode-m4b`; embed → `POST /api/tools/item/:id/embed-metadata?backup=1`; metadata preview → `GET /api/items/:id/metadata-object`; running task from `qk.tasks()` shows progress from `useTaskProgress`.

**Parity routes:** chapters (empty and filled, lookup modal open), edit tracks, manage (m4b and embed), actor `root`.

- [ ] Run the area template steps 1–8. Commit `feat(client): audiobook chapters, track order and manage tools`.

---

### Task 8: Collections, playlists, authors (wave C, after Task 4)

**Legacy:** `pages/{collection/_id,playlist/_id,author/_id}.vue`, `components/tables/{CollectionBooksTable,PlaylistItemsTable}.vue`, `components/tables/collection/BookTableRow.vue`, `components/tables/playlist/ItemTableRow.vue`, `components/modals/collections/*.vue`, `components/modals/playlists/*.vue`, `components/modals/authors/EditModal.vue`.

**Owns:** `pages/{collection/$id,playlist/$id,author/$id}.tsx` (and their route files: legacy `asyncData` redirects in `beforeLoad`), the tables and rows above, `components/modals/collections/*.tsx`, `components/modals/playlists/*.tsx`, `components/modals/authors/EditModal.tsx` (stubs among them), `api/collections.ts`, `api/playlists.ts`, `api/authors.ts`, `client/scripts/parity/routes/collections.ts`.

**Interfaces:** Consumes Task 1 (`qk.libraryCollections`, `qk.libraryPlaylists`, `useUiStore().modals.{collections,batchCollections,editCollection,playlists,editPlaylist,editAuthor}`, `selectedMediaItems`), Task 2 (`CollectionCover`, `PlaylistCover`, `AuthorImage`), Task 4 (`AuthorCard`, `ItemSlider`, `LazyBookCard`), Task 5 (`OpenCloseModal` via `openGlobalModal('rssFeed')`; merged before Task 8 starts, so parity shows the real modal, not the stub).

**Tests:**
- Collection page: `GET /api/collections/:id?include=rssfeed`; drag reorder → `PATCH /api/collections/:id` with the `CollectionBooksTable.vue` body; remove book → `DELETE /api/collections/:id/book/:bookId`; "create playlist from collection" → `POST /api/playlists/collection/:id`; delete → confirm → `DELETE /api/collections/:id` → navigate to the collections shelf.
- Playlist page: reorder → `PATCH /api/playlists/:id` with the `PlaylistItemsTable.vue` body; remove item → `DELETE /api/playlists/:id/item/:libraryItemId[/:episodeId]`; play all → `bus 'play-item'` with the queue built like legacy; delete.
- Collections add/create modal: list from `GET /api/libraries/:id/collections` (`qk.libraryCollections`, socket keeps it fresh); single item add/remove → `POST /api/collections/:id/book` / `DELETE /api/collections/:id/book/:itemId`; batch (`batchCollections`) → `POST /api/collections/:id/batch/add|remove`; create → `POST /api/collections`. Bodies from `collections/AddCreateModal.vue`.
- Playlists add/create modal: list from `GET /api/libraries/:id/playlists`; add/remove → `POST /api/playlists/:id/batch/add|remove`; create → `POST /api/playlists`. Bodies from `playlists/AddCreateModal.vue`. Edit modals → `PATCH /api/collections/:id`, `PATCH /api/playlists/:id`.
- Author page: `GET /api/authors/:id?include=items,series`; edit modal save → `PATCH /api/authors/:id` (merge-into-existing-author response handled like legacy), quick match → `POST /api/authors/:id/match`, remove image → `DELETE /api/authors/:id/image`, delete author.

**Parity routes:** collection page, playlist page, author page, each modal open (empty and with items), actors `root` and `user`.

- [ ] Run the area template steps 1–8. Commit `feat(client): collections, playlists and authors`.
