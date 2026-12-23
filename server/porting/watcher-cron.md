# Deviations: watcher + cron

Each row: what legacy does, what this server does, why. Anything not listed here or in the other `server/porting/*.md` files is meant to match legacy exactly. Format and rules: `server/PORTING.md` (Recipe step 8).

Plan 3 area WC (`lib/cron.ts`, `lib/file-ignore.ts`, `db/startup-cleanup.ts`, `lib/watcher/`, `watcher-cron/`).

| Area | Legacy | Here | Why |
| --- | --- | --- | --- |
| Cron timing (`lib/cron.ts`) | `Scheduler.start` checks the current second, then re-arms `setTimeout(1000)` after the work, with missed-run recovery off: the checks drift later than 1000 ms, so when a check crosses a second boundary that second is never checked (a task whose only matching second it was does not run, e.g. a `30 0 * * *` job skipped that night, once per 1 s of accumulated drift (about every 1000 s at 1 ms per check)), and a timer that fires a few ms early can run the same second twice. | Same: ported as is. | Legacy behaviour (`libs/nodeCron/scheduler.js`); kept, as every legacy bug that is not a security bug. `test/lib/cron.test.ts` therefore asserts no once-per-second guarantee. |
| Vendored watcher (`lib/watcher/`) | `libs/watcher` reads the platform from `os.platform()`. | Vendored watcher: platform constants fixed to Linux (`HAS_NATIVE_RECURSION = false`). | Legacy took the same branch on Linux, so behaviour on the deploy target is unchanged. |
| Vendored watcher stat (`lib/watcher/ripstat/`, P3-R23) | `ripstat` stats through Node's internal `process.binding('fs').FSReqCallback` and reads `S_IF*` from `process.binding('constants')`. | The first attempt is `fs.stat(path, { bigint: true })` and the constants are `fs.constants`; the retry branch is unchanged. | Bun has no `FSReqCallback`: every path looked missing and the watcher watched nothing, without an error. |
| Watcher dotfiles (`lib/watcher/`) | `Watcher.js` passes `ignored: /(^|[\/\\])\../`; the library only reads `ignore`, so it reports dotfiles and `addFileUpdate` drops them with `shouldIgnoreFile`. | Same: the option stays and has no effect; dotfiles are filtered later by `shouldIgnoreFile`. | Legacy behaviour. |
