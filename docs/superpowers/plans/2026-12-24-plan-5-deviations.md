# What is different from 2.38.0

Everything else behaves as before. This list holds what you, your users or an app can notice, one line each. The technical
records, including differences nobody can see, are in `server/porting/*.md`.

## Your files and data are safer

- Cancelling an m4b encode at a bad moment no longer empties or loses the original audio.
- Backups made before an encode or an embed no longer overwrite each other, also when two discs have files with the same name.
- An encode stops with an error when the file it would replace cannot be backed up. Before, it went on and the original was lost.
- A full disk or a crash while metadata is written into an audio file leaves the original whole.
- Writing metadata into an audio file now replaces the file. A hard link to it (some people seed the same file as a torrent) keeps the old content.
- Every encode, and every embed with a backup, keeps its own set of original files in the items cache. It grows until you purge the items cache.
- A network share that is not connected no longer makes the books and episodes on it look deleted. The scan fails with a message, or leaves them as they are.
- Because of that, a library folder that is completely empty counts as "not connected": after you delete the last book on disk, it is not marked as missing.
- A book moved to another folder keeps its progress when its audio files are the same.
- A new book no longer takes over the progress of a deleted one by accident.
- One broken file no longer stops the scan of the whole library. The scan skips it and tries again next time.
- A scan no longer hangs for ever on a file that cannot be read. After 10 minutes it goes on without that file.
- Uploads and downloads with a long Chinese, Japanese or Korean name no longer fail. The name is shortened.
- Uploaded files appear in the library only once the whole upload has been copied, so a stop or a crash leaves no cut-off book there.
- Replacing files by an upload needs free space for the new files next to the old ones. On the rare network drive that does not allow a file to be replaced by renaming, such an upload fails and the old file stays. Before, the server wrote over it.
- A podcast download that breaks off no longer leaves half an episode behind, and no longer blocks the downloads after it.
- An episode is no longer added twice when a scan runs during its download.
- Automatic deletion of old episodes no longer deletes a file that another episode still uses.
- Importing a podcast list (OPML) can no longer create a podcast that owns your whole library folder.

## Backups

- A failed or unreadable backup never replaces a good one.
- A restore checks the backup first. If something is wrong, nothing changes and a message says why.
- While a scan, download or encode runs, a restore is refused and the message names what is running.
- After a restore, schedules, shares, library watching and OpenID work with the restored data at once, without a restart.
- A restore no longer deletes the original audio files that an earlier encode kept.
- A backup made before version 2.35.0 is refused. Restore it on 2.38.0 first.

## Who can see what

- Search results, statistics and the narrator list no longer show books a user may not open.
- Collections and playlists no longer show such books.
- Public feeds and share links hold only books that the admin who made them may open. If that admin loses access, the link stops working.
- A share made without download permission refuses downloads at once. Before, it could allow them until a restart.
- Live updates about new items, episodes and feeds go only to users who may see the item. Updates about authors and series go only to users who may open the library.
- The address of a public feed is shown only to users who may open everything in it.
- When a playlist holds a book its owner may no longer open, the owner cannot change its order. The server answers with an error.
- A user can no longer change another user's listening session or progress, or save a session for a hidden book.
- An admin limited to some libraries can no longer scan or match books outside them.
- Whoever is deactivated or deleted is disconnected at once.
- An imported podcast marked as explicit is stored as explicit, so users without that permission no longer see it.
- A book can become explicit from its audio tags when it is scanned, and is then hidden from users without that permission.
- Still as before: the filter menus and some statistics show the names of authors, genres, tags and series of hidden books.
- Still as before: every signed-in user can see the tasks of the server. The task of an encode or embed shows the title of the book, a podcast download shows the title of the episode, and a podcast list import (OPML) shows the titles of podcasts it could not add. This includes books and podcasts hidden from that user.
- Still as before: a live connection opened with an API key stays open when that key is deactivated or deleted. It is closed when the user is.

## Signing in

- Sign-in with OpenID must be finished within 10 minutes, else the user starts again.
- OpenID providers that send unsigned tokens, or use very short keys (under 2048 bits), are refused.
- A changed OpenID secret or address works at once, without a restart.
- The addresses that apps use to come back after an OpenID sign-in can have more forms, such as `com.example.app:/path`. Dangerous ones such as `javascript:` are refused.
- A password in the web address of the login request is no longer accepted. The apps do not do this.

## Listening

- A book marked as unfinished together with a position keeps that position. Before, it started at 0.
- "Finished at 100 percent" now works, and an item is finished from exactly the percentage you set.
- A wrong book length that an app sends while it syncs a listening session no longer replaces the right one.
- Books listened to offline are synced correctly the first time. Before, some sessions could be skipped.
- The percentage follows when an app sends only the position.
- The length of a book no longer counts tracks you switched off.
- Bookmarks of a deleted book can be removed.
- The description of a playlist can be cleared.
- When playback cannot go on because the server's converter was stopped or the disk is full, the player gets an error and no longer waits for ever.

## Libraries and scanning

- Chapters: books of several files, of which only some have chapters, get a more complete chapter list at the next scan.
- Chapters: files take their names from the title tags in more cases.
- Series can also be read from the `MOVEMENTNAME` and `MOVEMENT` tags, and from the `mvnm` and `mvin` fields of m4b and m4a files. Such books can gain a series at the next scan that reads them again.
- Accented letters in old `.nfo` files, and more e-book metadata files (OPF), are read correctly.
- A second e-book you marked as supplementary stays that way after a scan.
- New books are found without a full library scan in more cases, for example in a folder named `1984` or beside a cover image in the author's folder.
- A replaced cover image shows at once. Before, the old picture could stay.
- Covers and author images can now be downloaded from servers that do not say what kind of file they send.
- Searching for `%` or `_` finds only those characters. Before, it found everything.
- "Not started" no longer lists e-books somebody is reading.
- Books without a number in a series are no longer sorted before number 1 because of an empty number.
- A cover inside a book file that unpacks to more than 50 MB is ignored.
- Books with equal sort values may appear in a slightly different order.

## Podcasts

- More feeds work: with an unescaped `&`, with a summary only, and on networks that mix IPv4 and IPv6 or have only IPv6.
- Please check podcasts on your own network: a feed, download or cover address is refused when any of the addresses behind its host name is private, unless you allowed that host. Before, one public address was enough.
- Downloads follow redirects between http and https.
- Spaces around titles in a feed are removed.
- Episode dates written by yt-dlp are read.
- Downloaded episodes carry the podcast's author as album artist and a standard date, so players such as Plex group them correctly.
- A deleted podcast stays deleted: its waiting downloads stop.

## Schedules

- Please check your own schedules: "every 2 hours from 1 to 23" now runs at 1, 3, 5 and so on, as the preview shows. Before, it ran at 2, 4, 6. The same holds for a step inside a range of minutes, such as every 5 minutes from 8 to 23, and for "every 2 days" or "every 3 months", which now count from 1. "Every 15 minutes" or "every 2 hours" without a range does not move.
- Lists with a step also move: in `1-5/2,8` the step now counts for its own part only, so it runs at 1, 3, 5 and 8. Before, it ran at 1, 2, 3, 4, 5 and 8.
- Week-day ranges that end on Sunday, such as Friday to Sunday, now run on exactly those days. Before, they ran on others.
- A schedule that is not valid is refused when you save it. Before, it could keep the server from starting.
- Podcasts no longer silently stop being checked after the last podcast of a schedule was removed.

## Tools and matching

- An OpenLibrary search gives at most 10 results. Before, it gave up to 100, and OpenLibrary then often refused the request.
- An Audible code in brackets in a title (`[B0...]`) finds exactly that book.
- Books with more than 255 chapters show all of them in players such as VLC. A few old players then show none.

## Running the server

- Requests or files that could stop the whole server now give an error, and the server goes on.
- `docker stop` ends the server cleanly within 10 seconds, also during a scan or an encode.
- The server is set up with environment variables only. The old start options such as `--port` are gone; the Docker image never needed them.
- A database older than 2.35.0 is not opened. Start 2.38.0 once first; the message says so.
- The server never downloads ffmpeg by itself. The Docker image contains it.
- Behind nginx with `USE_X_ACCEL`, covers and files with a `%` in their path now work.
- An unknown page address shows the app with its own "not found" page.

## For apps and scripts that use the API

- Addresses are case-sensitive: `/api/Libraries` is not found, `/api/libraries` works. No known app uses the first form.
- A downloaded e-book now also carries its file name.
- `GET /api/me/progress` can be limited to one item with `libraryItemId`.
- A search for a match with the id of a hidden book answers "not found".
- An API key answer never contains the owner's password hash or token.
- An invalid password value for a user is refused. Before, it silently removed the password.
- The server no longer hands out its own copy of the Socket.IO client script. The apps bring their own.
