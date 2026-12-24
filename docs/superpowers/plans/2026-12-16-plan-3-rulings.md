# Plan 3 rulings (coordinator decisions taken on the owner's behalf)

Taken from the Plan 3 SDD ledgers before their workspace was removed. The numbered rulings P3-R1 to P3-R26 are in the index (`2026-12-16-plan-3-realtime-background.md`, "Plan 3 rulings"). This file holds the others: decision, reason, and what it costs if wrong. Issue numbers are upstream audiobookshelf issues. Rows in `server/porting/*.md` and `client/PORTING.md` describe the resulting behaviour.

Two rules stand behind most of them: legacy wins over a brief, and a legacy bug that loses user data, stops the server or leaks data is fixed, not ported.

## Owner decisions

- 2026-12-23: open upstream issues that fit are fixed in the rewrite. Nothing is posted upstream.
- 2026-12-23: a finished area branch is merged into `feat/modernize-stack` once its CI is green. `master` stays with the owner.
- 2026-12-23: work stops after Plan 3. Plan 5 starts only on the owner's word.
- Open: whether the Apprise URL gets a private-address guard. Until then it has none, as in legacy.

## Shared (SH)

- The planners' consistency pass counts as the pre-flight; the coordinator did not read all plan lines again. Little to gain. Cost if wrong: a conflict shows up in a task review.
- `message_all_users` without a payload no longer stops the server, a security (availability) fix. Cost if wrong: one row relabelled.
- `FFMPEG_PATH` / `FFPROBE_PATH` fall back to `PATH`, and `ffprobeJson` rejects with the JSON error, as legacy; the brief was wrong. Cost if wrong: none.
- `SKIP_BINARIES_CHECK` is ported in full: an unset path is a failed start. Cost if wrong: a start-up refusal legacy also has.
- `deps.background.sockets` and `.binaries` are checked with `instanceof` at start instead of a new typed member. Keeps SH1's signatures. Cost if wrong: a member is added later.
- The HTTP idle timeout is 50 s once sockets are mounted. Accepted: still tighter than legacy's Node.
- One writer per worktree. Two workers in one tree led to an amended pushed commit. Cost if wrong: more worktrees.
- Lost events in the first milliseconds after `fs.watch` are handled in the tests, not in `lib/watcher`: only macOS loses them, and Linux is the only target. Cost if wrong: a file added within milliseconds of the start waits for the next scan.
- While no local Linux container is available, the GitHub run is the Linux check. Cost if wrong: one more CI round.
- A changed, deactivated or deleted user reaches the open sockets at once (`usersChanged`), also after a restore; the sockets of an inactive or deleted user are closed. Cost if wrong: one call. A socket opened with an API key that is deactivated later stays open, as in legacy.
- Author, series, item and library events go only to users of that library. Tag and explicit limits are not looked at for `item_removed`, nor for author, series and library events; `item_added` and `item_updated` respect both. Cost if wrong: one filter.

## Scanner (SC)

- `xmlToJSON`, `sanitizePath` and the image types are shared exports, not copies. One copy of a security check. Cost if wrong: none.
- The shared `<metadata>/tmp` race between two cbr files stays as legacy. Cost if wrong: a unique temp folder, a few lines.
- `lib/file-ops.ts` copies when a rename answers `EPERM`, and an upload streams when a copy fails: on some network mounts the old cover would be gone, or uploads fail. Cost if wrong: one small helper.
- A cover that is a symlink in the library is copied as an image, not as a link. Cost if wrong: one branch.
- A folder named like an inherited object member (`constructor`, `__proto__`) is an ordinary item: an uploader could stop the server. Cost if wrong: none.
- A root file and a folder of the same name in one batch: the folder's list wins. Only a watcher batch can see both. Cost if wrong: one condition.
- Unreadable OverDrive markers count as no markers, and no parser throws on unexpected content: one uploaded file could stop legacy. Cost if wrong: one condition.
- Logged documents are cut at 100 levels and 10,000 characters: a 287-byte epub made a 72 MB log line. Cost if wrong: a constant.
- Unpacking stops at 10 MB for documents and 50 MB for covers. Cost if wrong: two constants.
- The HTML sanitizer needs no length limit: 8.8 MB took at most 1.6 s. An earlier ruling to add one is withdrawn.
- An error at one item is logged and that item skipped; it never ends a scan or a batch. Each item is one transaction. Cost if wrong: a row and a condition.
- An existing cover is kept when a cover is taken out of an ebook. Cost if wrong: one condition.
- An epub cover path that is no file, and `ann` beside `Ann` in a new book, no longer fail the scan. Cost if wrong: two rows.
- Author and series names in another case do not cost a book its author while the filter data is not loaded. Cost if wrong: one lookup without case. With the filter data loaded names stay exact, as legacy: a new spelling is how a user corrects a name. Cost if wrong: one shared lookup.
- A podcast with an unreadable folder or file is left as it is until it can be read, and a completely empty podcast folder with known episodes counts as not mounted: an unmounted share looks exactly like that, and progress cannot be brought back. Cost if wrong: episodes of a folder emptied on purpose stay until they are deleted in the app.
- The same for libraries: an empty library folder that had items is not mounted, an unreadable one fails the scan before anything changes, and items at, above or below an unread path are left alone. Cost if wrong: items deleted together with everything else stay listed.
- Playlist entries are cleaned after the commit. Cost if wrong: entries that are not shown stay until the next start.
- A file replaced in a podcast folder that was renamed too is removed and added again, as legacy. Cost if wrong: the progress of one episode in a rare double change.
- A disabled track whose file changed is enabled again, as legacy. Ebooks scanned under `audiobooksOnly` stay supplementary until the user picks one. Cost if wrong: one click for the user.
- 10 minutes for one ffprobe. Cost if wrong: a constant.
- Scans of one item run one after the other: two at once can add an episode twice. Cost if wrong: a scan waits.
- An item left alone answers `NOTHING`, with no message in the client; the log names it. Cost if wrong: a client text.
- An inode alone never matches an item: a stored file with the same inode and size must be there too. ext4 gives a deleted folder's inode to the next new one, so a deleted book's progress moved to an unrelated book. Cost if wrong: a folder renamed with all its files replaced becomes a new item.
- Watcher batches of a library wait for its scan, and a scan waits for a running batch; a match-all holds nothing back, and batches of different libraries may run together. Otherwise a new item is added twice. Cost if wrong: a batch starts later.
- An item counts as moved only when it is no longer at its path. It still is when its file is there, when its folder has media of its own (not only its stored files), or when that cannot be told: a hard link, or one file moved out of a book, does not take the item and its progress. By library scan and by watcher batch. Cost if wrong: one condition.
- When a file moved out of a book becomes a single-file item in the library folder, the book is scanned too: the watcher reports only the new path. Cost if wrong: one more item scan.
- A watcher batch ends its task whatever happens, an empty batch too, and a failed one does not hold up the next; one bad item is logged and skipped. An open task would block every restore. Cost if wrong: none.
- In a watcher batch a deleted item follows the rules of the single item scan: not missing when the library folder is empty, counted and sent once. Cost if wrong: one condition.
- Items above and below a changed folder are compared exactly, not with `LIKE`: `_` and `%` in a folder name hid new books. Cost if wrong: one query.
- A watcher batch finds new books as a library scan does: changes below a folder that also has a changed file of its own are grouped folder by folder, media files come first and the least deep before the others, and groups without a media file last. In legacy a cover, or the order of the reported files, could merge, split or hide new books. Cost if wrong: one sort and one split.

## Watcher and cron (WC)

- The area was merged before SC1: the plan's merge order applies only when several areas are ready. Cost if wrong: none seen, there was no conflict.
- The dotfile test asserts legacy: the library ignores the `ignored` option and `shouldIgnoreFile` filters. Cost if wrong: none.
- A failed watcher batch is caught, logged, and its task marked as failed: a file name must not stop the server. Cost if wrong: one catch.
- The vendored rename lock timer is `unref()`ed instead of torn down. Cost if wrong: one line.
- Every cron callback catches and logs: a locked database at 00:30 must not stop the server. Cost if wrong: one catch each.
- An invalid library cron expression in the database is logged and skipped at start. In legacy one bad request kept the server from ever starting again. Cost if wrong: one condition.
- A file moved from one item to another queues only its new path, as legacy: the old book keeps a stale track until the next library scan. Cost if wrong: one more queued path.
- An emptied podcast cron no longer blocks its expression until a restart (#5090). Cost if wrong: one line.
- Steps in cron ranges count from the start of the range (#5453), in every field, and Sunday at the end of a week-day range is 7, at its start 0. Schedules move; see the release notes. Cost if wrong: one line each.

## Podcasts (PD)

- File names are limited to 255 bytes in UTF-8 and in UTF-16 (#4121), on the server and in the client. Names legacy could write stay the same. This replaces P4-R5. Cost if wrong: one limit.
- Dates in tags keep their `Z`. Without it a rescan shifts the time by the server's time zone. Cost if wrong: one character.
- P2-R40 is reversed for episode audio, covers and author images (#5230): redirects between http and https are followed, every hop is checked, no credential is sent on. Feeds keep the rule. Cost if wrong: one flag.
- A download cut by a server stop removes its own partial file, never a complete one. A later scan would add half an episode. Cost if wrong: none, a partial file has no value.
- `episode_added` and the `episode_download_*` events go only to users who may open the podcast: feed addresses often hold a private token. Access is checked with the item as it was when queued. Cost if wrong: an async port method.
- Tasks still go to every user, episode and podcast titles included, as legacy. Cost if wrong: a shared filter later.
- Removing the oldest episode recomputes the item's size, replaces a stale file entry, and treats an unreadable date as none. Cost if wrong: one condition each.
- OPML import: a failed feed's task shows only the host of its address, and the feed's explicit flag is stored. Cost if wrong: a less precise message, one value.
- An episode downloads into a dot file beside its target and gets its name and rows while no scan is at the podcast. Nothing is held during the download itself. Cost if wrong: one rename.
- A new download at the path of an episode whose file is gone keeps that episode's id and everyone's progress only when it is the same episode, by guid or else by address. Any other old episode there is removed. Cost if wrong: one condition.
- A queued download of a deleted podcast fails before it creates the folder. Cost if wrong: one lookup.

## Media tools (MT)

- `resizeImage` takes the `FfmpegRunner` (`CacheManagerDeps.media`, passed in `areas/items.ts`), two small edits of Plan 2 code: every ffmpeg run goes through the runner. Cost if wrong: one commit reverted.
- Only a kill sent by the server is a cancel; one from outside (out of memory) is a failure. In legacy that task hangs for ever. Cost if wrong: one condition.
- Once tracks are being backed up or moved, a cancel is ignored and the encode finishes. Legacy left the first track empty. Cost if wrong: one condition.
- Backups of same-named tracks get different names, compared without case, and no backup is ever replaced or deleted by a later job: it can be the only untouched original. Cost if wrong: the item cache grows until it is purged.
- No track or other library file is overwritten without a complete backup. Cost if wrong: one early return.
- An embed replaces the file by a rename, never in place. The file gets a new inode; hard links are no longer shared and extended attributes are lost. Cost if wrong: a scan updates the inode.
- The temp file of a killed embed is removed: a scan would add it as a track. Cost if wrong: one unlink of our own file.
- An encode and an embed of one book at once stay possible, as legacy. Cost if wrong: one check.
- Closing or resetting a stream waits for the exit of its ffmpeg (legacy `waitCancelTranscode`), at most 10 s: a segment still being written would keep the folder alive. Cost if wrong: one wait.
- `/hls` keeps legacy's access rule: the random session id is the only credential, since players ask for segments without a token. Cost if wrong: who learns a live session id can stream that one book.
- At shutdown a running file move gets 4 s, then it is cut. Cost if wrong: one incomplete library track, its original is in the item cache.
- An unfinished `<base>.m4b` left in the item cache by a crash is kept: nothing tells it from a backup. Cost if wrong: disk space.
- All slots that wait for running work stop at the same time (task C): one after the other their limits add up to 12.8 s of the 10 s allowed, and none that protects data is shortened. Cost if wrong: one list in `background.ts`.
- Every temporary file in a library folder has a leading dot: scans ignore dot files. When a failing mount leaves the temporary file as the only copy, it stays hidden, and only the log names it. Cost if wrong: one name.
- `stream_reset` goes only to the listener: `/hls` asks for no login, so the stream id is the key. Cost if wrong: one call.

## Backups, notifications, mail (BN)

- Notification settings are read again after a send, so an admin's edit survives, as legacy's shared object does. Cost if wrong: none.
- A mail in flight at shutdown is waited for within the shutdown limit, not aborted. Cost if wrong: one abort hook.
- `busy_timeout` is 1000 ms on every connection, as in legacy; Bun's default is 0. Cost if wrong: one pragma.
- An upload is checked under a temporary name and renamed only when valid: in legacy a bad upload destroys a good backup of the same name. Cost if wrong: one rename.
- Leftover temporary files are removed at start, by strict name. Cost if wrong: one line.
- A backup with an invalid `createdAt` gets its file time: legacy's `NaN` could make the clean-up delete the wrong backup. Cost if wrong: one fallback.
- The zip reader never gives more than the archive's directory states, and every error is one of the call. A crafted zip could stop legacy. Cost if wrong: a zip with a false size is refused.
- Restores, backups and uploads run one after the other. A restore checks everything before it touches the live rows. A failure after that is reported as partial. Cost if wrong: the admin waits.
- A restore is refused while a task runs or a single item is scanned: the job would write old rows into the restored database. Cost if wrong: the admin waits or restarts.
- A restored backup folder that cannot be used here is not taken over: restoring on a new machine is the main use, and the next start must work. Cost if wrong: one setting.
- Only foreign key violations the backup did not already have refuse a restore. A damaged live database gets its own message with the steps to recover; the server does not swap the file itself. Cost if wrong: a file swap is added.
- A restore empties the image cache only: the item cache can hold the only originals of an encoded book. The admin's own purge still removes everything. Cost if wrong: disk space.
- A running quick match refuses a restore too. The match of an author counts too. Cost if wrong: the admin waits.

## Upstream issues and security

- #5250: a book whose file says explicit becomes hidden from restricted users. Intended. Books already in the library keep their stored value, even when the audio tag changes: `metadata.json`, which always holds one, wins by default, and unchanged files are not probed again. `rtng` 4 counts as explicit too. Cost if wrong: one source.
- #5048: Open Library answers are limited to 10. Cost if wrong: one number.
- #5844: "unfinished" with a position keeps the position, also past the finish threshold; without one it resets to 0. The issue's third point (a stale session overwrites newer progress) is left: it needs a design. Cost if wrong: one condition.
- #5011: comic pages are sorted by their full path. Saved page numbers of oddly named archives can point elsewhere. Cost if wrong: one sort.
- #5673: batch download uses the existing, documented download address form. Cost if wrong: one address.
- #5729: only `B0` and 8 characters in brackets count as an ASIN. Cost if wrong: one pattern.
- Identical full chapter lists after an intro give one chapter per file, as legacy; an earlier ruling is reversed, since it made chapters beyond the end of the book. Cost if wrong: one condition.
- The client may have texts in `en-us.json` that legacy lacks. Cost if wrong: untranslated texts in other languages.
- A feed's address is shown only to users who may open every item in it. No exception for the feed's owner, and the books of the stored episodes count too. Cost if wrong: an address stays hidden from a few users.
- CodeQL alerts on `PreviewCover.tsx` (67, 68) are false positives: an image source, and a link that takes only http(s). The owner may dismiss them.
