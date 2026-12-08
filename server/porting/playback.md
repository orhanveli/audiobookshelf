# Deviations: playback (A4)

Each row: what legacy does, what this server does, why. Anything not listed here or in the other `server/porting/*.md` files is meant to match legacy exactly; a contract diff that is not covered by a row is a bug. Format and rules: `server/PORTING.md` (Recipe step 8).

Plan 2 A4.

| Area | Legacy | Here | Why |
| --- | --- | --- | --- |
| Session sync | `syncSession` calls `saveSession(session)` without awaiting it (`PlaybackSessionManager.js:405`), so `/sync` and `/close` can answer before the row is written. | The save is awaited before the answer. | Same writes and responses; only removes a race a client could see as a missing session right after `/sync`. |
| Transcode track redirect | `res.redirect(contentUrl)` (`SessionController.js:313`): 302 with Express's `Found. Redirecting to …` body. | 302 with the same `Location` and an empty body. | Only reachable for transcode sessions, which need Plan 3's `TranscodePort`; the pending case `contract/cases/pending/plan3/playback.ts` pins it when Plan 3 lands. |
