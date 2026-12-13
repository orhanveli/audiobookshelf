# Deviations: admin (A8)

Each row: what legacy does, what this server does, why. Anything not listed here or in the other `server/porting/*.md` files is meant to match legacy exactly; a contract diff that is not covered by a row is a bug. Format and rules: `server/PORTING.md` (Recipe step 8).

Plan 2 A8.

| Area | Legacy | Here | Why |
| --- | --- | --- | --- |
| Static files | `express.static(appRoot/static)` (`Server.js:348`) serves `<appRoot>/static`, a directory legacy does not ship: every path falls through to the next route. | Not ported. | Nothing to serve; same answers. |
| `DELETE /api/tags/:tag`, `/api/genres/:genre` (security fix, P2-R26) | The param is decoded a second time with `decodeURIComponent` (`MiscController.js:445, 583`); a param that decodes to a lone `%` (`/api/tags/%25`) throws in the async handler and legacy's `unhandledRejection` handler exits the process (`Server.js:249-252`). | 500 page; nothing changes. Pinned in `test/admin/settings.test.ts`. | Any admin request must not stop the server. |
| `PATCH /api/sorting-prefixes` (security fix, P2-R26) | `p?.trim?.()` (`MiscController.js:235`) throws on an object entry whose `trim` key holds a value (`{ "trim": "x" }`); the process exits. | 500 page; the prefixes are not saved. Pinned in `test/admin/settings.test.ts`. | As above. |
| `POST /api/tags/rename`, `/api/genres/rename` (security fix, P2-R26) | The names go into `IN (:tags)` unchecked (`libraryItemFilters.js:15`): Sequelize throws on a plain object (`Invalid value`), and an array of other than one element becomes a row value or `()`, which SQLite refuses; the process exits. A one-element array is its element, a number or boolean a literal: those still run. | 500 page for the throwing shapes, before any change; the others as legacy (contract cases). Pinned in `test/admin/settings.test.ts`. | As above. |
