# Deviations: metadata (A7)

Each row: what legacy does, what this server does, why. Anything not listed here or in the other `server/porting/*.md` files is meant to match legacy exactly; a contract diff that is not covered by a row is a bug. Format and rules: `server/PORTING.md` (Recipe step 8).

Plan 2 A7.

| Area | Legacy | Here | Why |
| --- | --- | --- | --- |
| Cover search | `BookFinder.findCovers` passes its `options` object as `search`'s `isbn` argument, so distance options never apply and a custom provider receives `isbn=[object Object]` | Same, ported as is (`book-finder.ts` `findCovers`) | Legacy bug, not security-relevant; no new behaviour |
| `GET /search/books?id=` | Looks the item up with `getExpandedById` and no access check: an id hidden from the user (tags, explicit, library) answers like a visible one, and an Audible search uses its duration for `matchConfidence` | Same, ported as is | Only reveals that an unguessable id exists; flagged for a ruling in the A7.1 report |
| MusicBrainz `User-Agent` | Passes its `audiobookshelf/<version>` `User-Agent` as a third `axios.get` argument, which axios ignores, so MusicBrainz sees an unidentified client and answers 403 | Same: the app's `User-Agent` is not sent | Legacy bug, ported; `MusicBrainz` is not called by any route |
| Provider requests: timeout, default headers, log text | Sent with axios' default headers (`User-Agent: axios/0.27.2`, `Accept: application/json, text/plain, */*`); axios 0.27 arms `timeout` on the socket; its error messages (`connect ECONNREFUSED …`) appear in provider log lines; OpenLibrary prints `Failed <message>` with `console.error` | Sent with `fetch`'s default headers; `timeout` bounds the whole request (`AbortSignal.timeout`), message `timeout of <n>ms exceeded`; network errors carry `fetch`'s message; OpenLibrary's line goes through `logger.error` | `fetch` has no socket timeout; provider answers are small. Logging only through `lib/logger.ts` (Global Constraints) |
| `POST /custom-metadata-providers` with an object or array `name`, `mediaType` or `authHeaderValue` | Sequelize's `create` throws (`string violation: … cannot be an array or an object`) inside the async handler; legacy's `unhandledRejection` handler exits the process (`Server.js:248-251`) | 400 `Invalid request body`, nothing stored or emitted; numbers and booleans are still accepted and stored as their text, as in legacy | Legacy security fix (P2-R26): any admin could stop the server. Pinned in `test/metadata/custom-providers.test.ts`; no contract case, it would stop legacy |
