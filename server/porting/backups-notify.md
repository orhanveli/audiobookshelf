# Deviations: backups, notifications, email

Each row: what legacy does, what this server does, why. Anything not listed here or in the other `server/porting/*.md` files is meant to match legacy exactly. Format and rules: `server/PORTING.md` (Recipe step 8).

Plan 3 area BN (`backups-notify/notification-service.ts`).

| Area | Legacy | Here | Why |
| --- | --- | --- | --- |
| Apprise post | `axios.post(appriseApiUrl, payload, { timeout: 6000 })`: JSON body, `User-Agent: axios/…`, redirects followed (`follow-redirects`), any status outside 2xx is an error; the debug line logs the parsed response body. | `fetch` with the same JSON body and `content-type: application/json`, `AbortSignal.timeout(6000)` over the whole exchange, redirects followed (fetch default), a status outside 2xx fails with axios's message `Request failed with status code <n>`; Bun's `User-Agent`; the debug line logs the response text. | No axios in the new server; Apprise reads only the JSON body. The URL stays unguarded (Plan 2 owner decision 1). |
| Counters written after a send | The fired counters are set on the one in-memory `Database.notificationSettings`, so an admin edit made while the sends run (up to 6 s each) is kept in the row saved afterwards. | The row is read again after the sends and only the fired fields (`lastFiredAt`, `lastAttemptFailed`, `numConsecutiveFailedAttempts`, `numTimesFired`, `enabled: false` at `maxFailedAttempts`) are copied onto the matching notifications before saving; a notification deleted meanwhile stays deleted. | There is no shared in-memory settings object; saving the snapshot read before the sends would drop that edit. Same saved row as legacy. Pinned in `test/backups-notify/notification-service.test.ts` (`a notification edited while a send runs keeps the edit`). |
| Notification queue on stop | No stop: pending sends die with the process. | `stop()` clears the `notificationDelay` timer and drops the queue; a send already running finishes without starting a new timer. | Global Constraints: every timer is cleared in `stop()`. |
