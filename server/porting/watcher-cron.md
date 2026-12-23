# Deviations: watcher + cron

Each row: what legacy does, what this server does, why. Anything not listed here or in the other `server/porting/*.md` files is meant to match legacy exactly. Format and rules: `server/PORTING.md` (Recipe step 8).

Plan 3 area WC (`lib/cron.ts`, `lib/file-ignore.ts`, `db/startup-cleanup.ts`, `lib/watcher/`, `watcher-cron/`).

| Area | Legacy | Here | Why |
| --- | --- | --- | --- |
| Cron timing (`lib/cron.ts`) | `Scheduler.start` checks the current second, then re-arms `setTimeout(1000)` after the work, with missed-run recovery off: the checks drift later than 1000 ms, so when a check crosses a second boundary that second is never checked (a task whose only matching second it was does not run, e.g. a `30 0 * * *` job skipped that night, once per 1 s of accumulated drift (about every 1000 s at 1 ms per check)), and a timer that fires a few ms early can run the same second twice. | Same: ported as is. | Legacy behaviour (`libs/nodeCron/scheduler.js`); kept, as every legacy bug that is not a security bug. `test/lib/cron.test.ts` therefore asserts no once-per-second guarantee. |
