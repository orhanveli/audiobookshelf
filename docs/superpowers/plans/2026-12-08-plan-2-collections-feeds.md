# Plan 2 · A5 Collections, playlists, RSS feeds, `/feed`

> Part of Plan 2. Read the index first: `docs/superpowers/plans/2026-12-08-plan-2-backend-api-areas.md` (Global Constraints, Review Focus, the Plan 3 seam, branches and merging), then the Interfaces blocks of the shared tasks in `2026-12-08-plan-2-shared.md` (S1–S7, referred to below by number). Branch `modernize/p2-collections-feeds`. Deviations go in `server/porting/collections-feeds.md`. Every task follows `server/PORTING.md` and ends with: `bun contract/src/run.ts --case <prefix>` for its prefixes (`collections:`, `playlists:`, `feeds:`, `feed:`) → no diffs, `cd server && bun test` → pass, `bunx tsc --noEmit -p server` and `-p contract` → clean, then its commit.

**Owns:** `server/src/routes/api/collections-feeds.ts`, `server/src/areas/collections-feeds.ts`, `server/src/services/collections-feeds/**`, `server/src/serializers/collection.ts`, `server/src/serializers/feed-xml.ts`, `server/src/lib/rss.ts`, `server/src/routes/feed.ts`, `server/test/collections-feeds/**`, `contract/cases/{collections,playlists,feeds,feed}*.ts`.

**Produces for other areas:** none (playlist entry removal and the playlist serializer are S7's `removeMediaItemsFromPlaylists`, `playlistToOldJSONExpanded`; feed lookup and close are S7's `FeedCore`).

## Inventory

Legacy: `routers/ApiRouter.js:81-82, 147-169, 315-319`, `Server.js:351-361`, `controllers/CollectionController.js`, `PlaylistController.js`, `RSSFeedController.js`, `managers/RssFeedManager.js`, `models/{Collection,Playlist,Feed,FeedEpisode}.js`, `libs/rss`.

| Route | Legacy handler | Task |
|---|---|---|
| `POST /api/collections` | `CollectionController.create` | A5.1 |
| `GET /api/collections` | `findAll` | A5.1 |
| `GET /api/collections/:id` | `findOne` | A5.1 |
| `PATCH /api/collections/:id` | `update` | A5.1 |
| `DELETE /api/collections/:id` | `delete` | A5.1 |
| `POST /api/collections/:id/book` | `addBook` | A5.1 |
| `DELETE /api/collections/:id/book/:bookId` | `removeBook` | A5.1 |
| `POST /api/collections/:id/batch/add` | `addBatch` | A5.1 |
| `POST /api/collections/:id/batch/remove` | `removeBatch` | A5.1 |
| `GET /api/libraries/:id/collections` | `LibraryController.getCollectionsForLibrary` | A5.1 |
| `POST /api/playlists` | `PlaylistController.create` | A5.2 |
| `GET /api/playlists` | `findAllForUser` | A5.2 |
| `GET /api/playlists/:id` | `findOne` | A5.2 |
| `PATCH /api/playlists/:id` | `update` | A5.2 |
| `DELETE /api/playlists/:id` | `delete` | A5.2 |
| `POST /api/playlists/:id/item` | `addItem` | A5.2 |
| `DELETE /api/playlists/:id/item/:libraryItemId/:episodeId?` | `removeItem` | A5.2 |
| `POST /api/playlists/:id/batch/add` | `addBatch` | A5.2 |
| `POST /api/playlists/:id/batch/remove` | `removeBatch` | A5.2 |
| `POST /api/playlists/collection/:collectionId` | `createFromCollection` | A5.2 |
| `GET /api/libraries/:id/playlists` | `LibraryController.getUserPlaylistsForLibrary` | A5.2 |
| `GET /api/feeds` | `RSSFeedController.getAll` | A5.3 |
| `POST /api/feeds/item/:itemId/open` | `openRSSFeedForItem` | A5.3 |
| `POST /api/feeds/collection/:collectionId/open` | `openRSSFeedForCollection` | A5.3 |
| `POST /api/feeds/series/:seriesId/open` | `openRSSFeedForSeries` | A5.3 |
| `POST /api/feeds/:id/close` | `closeRSSFeed` | A5.3 |
| `GET /feed/:slug` | `RssFeedManager.getFeed` (no auth) | A5.3 |
| `GET /feed/:slug/cover*` | `RssFeedManager.getFeedCover` (no auth) | A5.3 |
| `GET /feed/:slug/item/:episodeId/*` | `RssFeedManager.getFeedItem` (no auth) | A5.3 |

`/libraries/:id/collections` and `/libraries/:id/playlists` are registered in this area's router with Plan 1's `requireLibraryAccess`; `/playlists/collection/:collectionId` before `/playlists/:id` (legacy order).

### Task A5.1: Collections

**Files:**
- Create: `server/src/services/collections-feeds/collections.ts`, `server/src/serializers/collection.ts`, `server/test/collections-feeds/collections.test.ts`, `contract/cases/collections.ts`
- Modify: `routes/api/collections-feeds.ts`, `areas/collections-feeds.ts`

**Interfaces:**
- Consumes: S5 `libraryItemToOldJSONExpanded`; S6 `checkCanAccessLibraryItem`, `userPermissionBookWhere`; S7 `FeedCore` (`include=rssfeed`, delete closes the feed); `ports.realtime`.
- Produces: `collectionToOldJSONExpanded(collection, items, user?)`, `getOldCollectionsJsonExpanded(user, libraryId, include: string[])` (legacy `models/Collection.js:34, 216-292`; books ordered by `collectionBooks.order`; items the user cannot access are filtered out), `getCollectionExpandedById(collectionId: string): Promise<{ collection: CollectionRow; items: LibraryItemExpanded[] } | null>` (legacy `Collection.getExpandedById`, `models/Collection.js:118`, no user filter; used by A5.3).

- [ ] **Step 1: Contract cases**: `GET /collections` and `/collections/:id` per actor (incl. `tagged`: hidden books filtered; `restricted` on a podcast-library collection 404), `include=rssfeed`; `GET /libraries/:id/collections` with `limit`, `page`, `include=rssfeed`; writes (`mutates`, `dbTables: ['collections','collectionBooks']`, `pairGroup: 'collections'`): create (admin; missing name 400; inaccessible library 403; `guest` without `update` 403), update (name, description, reorder `books`), add/remove book, batch add/remove (`removeBatch` with a bad body → 500, legacy quirk), delete (closes the fixture feed if it belonged to the collection; `guest` 403).
- [ ] **Step 2: Unit test**: emits go to the acting user only (`collection_added/updated/removed`), delete also emits `rss_feed_closed` through `FeedCore`.
- [ ] **Step 3: Run** → FAIL. **Step 4: Implement.** **Step 5: Run** → PASS. **Step 6: Commit** `feat(server): collections`

### Task A5.2: Playlists

**Files:**
- Create: `server/src/services/collections-feeds/playlists.ts`, `server/test/collections-feeds/playlists.test.ts`, `contract/cases/playlists.ts`
- Modify: `routes/api/collections-feeds.ts`

**Interfaces:**
- Consumes: S5, S6 as above; S7 `playlistToOldJSON`, `playlistToOldJSONExpanded`, `getPlaylistExpanded`, `removeMediaItemsFromPlaylists`; A5.1 `collectionToOldJSONExpanded` for `createFromCollection`.
- Produces: `getOldPlaylistsForUserAndLibrary(userId, libraryId)` (legacy `models/Playlist.js:37`; items ordered by `playlistMediaItems.order`, episodes and books mixed; serialized with S7's `playlistToOldJSONExpanded`).

- [ ] **Step 1: Contract cases**: reads per actor (a playlist is visible to its owner only: other user 403 / 404 per legacy middleware); `GET /libraries/:id/playlists`; writes (`mutates`, `dbTables: ['playlists','playlistMediaItems']`): create with book and episode items (bad item 400), update, add item (duplicate 400), remove item (last item → playlist removed, 200 with legacy body), batch add/remove, delete, `createFromCollection` (unknown 404, empty collection 400).
- [ ] **Step 2: Unit test**: removing the last item emits `playlist_removed`, otherwise `playlist_updated`, to the owner.
- [ ] **Step 3: Run** → FAIL. **Step 4: Implement.** **Step 5: Run** → PASS. **Step 6: Commit** `feat(server): playlists`

### Task A5.3: RSS feeds API and `/feed`

**Files:**
- Create: `server/src/services/collections-feeds/feeds.ts`, `server/src/serializers/feed-xml.ts`, `server/src/lib/rss.ts` (TypeScript port of `legacy/server/libs/rss` and the parts of `libs/xml` it uses), `server/test/collections-feeds/feed-xml.test.ts`, `contract/cases/feeds.ts`, `contract/cases/feed.ts`
- Modify: `routes/api/collections-feeds.ts`, `routes/feed.ts`

**Interfaces:**
- Consumes: S7 `FeedCore`, `feedToOldJSON*`; S3 `sendFile`, `pipeFile`, `getAudioMimeTypeFromExtname`, `originalHostPrefix`; A5.1 `getCollectionExpandedById` (collection feeds); `ports.realtime`. Series feeds load the series with its books through a port of legacy `Series.getExpandedById` (`models/Series.js:62`: `getBooksExpandedWithLibraryItem`, no user filter) in `services/collections-feeds/feeds.ts`; S6 `getLibraryItemsForSeries` does not fit here, because it filters by a user and a public feed has none.
- Produces: `openFeedForItem/Collection/Series(userId, entity, options: { serverAddress: string; slug: string; metadataDetails?: unknown })`, `checkFeedRequiresUpdate`, `updateFeedForEntity` (legacy `RssFeedManager.js`, `models/Feed.js`), `buildFeedXml(feed, hostPrefix: string, now: Date): string` (legacy `Feed.buildXml`, `models/Feed.js:575-631`; `now` is the `lastBuildDate` legacy's `rss` takes from `new Date()`, `libs/rss/index.js:46`). The route passes `originalHostPrefix(c)` and `new Date()`.

- [ ] **Step 1: Contract cases**: `GET /api/feeds` (admin; user 403); open for the `Ebook Only` item (no audio → legacy's 400), for `Book 1` (slug in body; existing slug 400; `mutates`, `dbTables: ['feeds','feedEpisodes']`), for a collection and a series; close (404 unknown); `GET /feed/<fixture slug>` as `anon` (XML bytes with `<ORIGIN>` placeholders and `bodyMasks: ['<lastBuildDate>[^<]*</lastBuildDate>']`, reason "legacy writes the request time"; also with `x-forwarded-proto: https` and `host: abs.example`), unknown slug 404, slug with `%00` 400; `/feed/<slug>/cover` and `/cover.jpg`; `/feed/<slug>/item/<episodeId>/01.mp3` (Range cases), unknown episode 404; a feed whose book changed after opening (setup: `PATCH /items/:id/media` title) → rebuilt XML on the next `GET /feed/:slug` (same `bodyMasks`).
- [ ] **Step 2: Unit test** `feed-xml.test.ts`: `buildFeedXml` for the fixture feed, with `now` set to the `lastBuildDate` in the captured file, equals legacy's XML byte for byte (captured with the legacy server into `server/test/fixtures/feed.xml`, host prefix `http://localhost:3333/audiobookshelf`).
- [ ] **Step 3: Run** → FAIL. **Step 4: Implement.** **Step 5: Run** → PASS. **Step 6: Commit** `feat(server): rss feeds and public feed routes`
