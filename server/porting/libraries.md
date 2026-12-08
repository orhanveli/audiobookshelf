# Deviations: libraries (A1)

Each row: what legacy does, what this server does, why. Anything not listed here or in the other `server/porting/*.md` files is meant to match legacy exactly; a contract diff that is not covered by a row is a bug. Format and rules: `server/PORTING.md` (Recipe step 8).

Plan 1 Task 9 (libraries read endpoints); Plan 2 A1 adds its rows here.

| Area | Legacy | Here | Why |
| --- | --- | --- | --- |
| `?include=stats` on `GET /libraries`, `?include=filterdata` on `GET /libraries/:id` | Adds `stats` per library / answers `{ filterdata, issues, numUserPlaylists, library }`. | Ignored: the plain payload. Cases are in `contract/cases/pending/libraries.ts`. | Needs the library-item filter queries; Plan 2's libraries worker. |
| `OPTIONS /api/libraries[/:id]` for a signed-in user | `Allow: GET,HEAD,POST` and `GET,HEAD,PATCH,DELETE` (the write routes exist). | `GET,HEAD`, derived from the routes registered. | Matches when the write routes are ported (pending cases). Anonymous `OPTIONS` is 401 in both and is registered. |
| `?limit=` / `?page=` on `/libraries/:id` | `req.query` is overwritten with the coerced number for later handlers. | Validated the same way, `c.req.query` left as sent. | Nothing reads it yet; the sub-resource handlers in Plan 2 must coerce again. |
| `GET /libraries` folder order | Folders of each library come back sorted by folder id: a query-planner effect of the join (automatic index on `libraryId, id`), not a declared ORDER BY. `GET /libraries/:id` has no such index and returns rowid order. Observed with legacy's SQLite 3.44.2 on a small DB; a DB with `sqlite_stat1` might plan differently. | Same: the list orders folders by id, the single library keeps rowid order. | Observable with two or more folders (UUIDs rarely sort in insertion order). Pinned in `test/http/libraries.test.ts`. |
| Response cache | `router.get(/^\/libraries/, apiCacheManager.middleware)` caches GET responses under `/api/libraries*` and, being a route, makes `OPTIONS /api/libraries/<anything>` answer 200 `Allow: GET,HEAD`. | No cache; those OPTIONS are the 404 page (unknown sub-path). | The cache is invisible except for staleness. The OPTIONS side is a pending case; it closes when the sub-resources exist, if the `GET,HEAD` route is added then. |
| Path case (R22) | Express routing is case-insensitive: `GET /api/Libraries` is 200 (verified against legacy). | Exact match: 404. | Lowercasing paths risks corrupting case-sensitive ids and params; no known client sends mixed-case paths. Pending case `mixed-case path`. |
| `GET /libraries/:id/items` ties | Rows that compare equal in the ORDER BY (or have none) come back in whatever order SQLite's plan gives after its startup `ANALYZE`. | Pinned: `libraryItems` row order, reversed for the index-backed sorts with `desc` (`bookOrder`); the series group keeps `bookSeries` row order. This server runs no `ANALYZE`. | A page must not change between requests; matches legacy on the fixture, may differ from a legacy plan on a large DB. |
| `filter=publishedDecades.<not a number>` | `BETWEEN NaN AND NaN`: SQLite error, 500. | Empty result. | Legacy's failure is a plain crash. |
