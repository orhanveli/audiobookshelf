# Plan 3 release notes: detailed record

Merged into the [upgrade guide](../../upgrade-to-2.39.md), which is what users read. This file keeps the details and the upstream issue numbers.

What a user of the legacy server (2.38) notices after the switch, from the scanner, watcher, schedules, podcasts, audio tools, streaming, backups, notifications and mail, and the upstream issues fixed on the way. Every item has a row with the details in `server/porting/*.md` or `client/PORTING.md`. Numbers are upstream audiobookshelf issues.

## Check these before or right after the update

- **Schedules can run at other times (#5453).** This concerns backup, library scan and podcast schedules. Look at yours if they use one of these forms:
  - A step in a range counts from the start of the range: hours `1-23/2` ran at 2, 4, 6, ... and now run at 1, 3, 5, ...
  - `*/n` in the day-of-month and month fields counts from 1: `*/2` ran on even days and now runs on odd days; month `*/3` now means January, April, July and October. Minutes, hours and week days with `*/n` alone do not move.
  - In a list, each step applies to its own part: minutes `*/15,5` ran every minute and now run at 0, 5, 15, 30 and 45.
  - A week-day range that ends on Sunday (`0`, `7` or `sun`) now means the days it names: `mon-sun` is every day, `fri-sun` is Friday to Sunday, `sat-sun` is the weekend. `0-7` is every day and `7-7` is Sunday only.
- **An invalid library scan schedule is refused** when you save it (#5831). One that is already stored is skipped at start with a log line; before, the server did not start.
- **Backups from a version before 2.35.0 can no longer be restored.** The server says so and changes nothing. Backups go both ways between 2.38 and this version.
- **ffmpeg and ffprobe are no longer downloaded.** The Docker image contains them; elsewhere set `FFMPEG_PATH` and `FFPROBE_PATH` or have them on the `PATH`.
- **Do not let two servers share one backup folder.** At start the server removes unfinished backup files there.

## Library scans

- A library folder that cannot be read, or is empty although it had items, no longer marks everything as missing: the scan stops, or leaves these items alone, and says why in the log (#5843). The same holds for podcast episodes, which were deleted together with everyone's progress. Side effect: when you delete the last item of a folder yourself, it is not marked as missing.
- Changes the folder watcher finds are handled as in a library scan:
  - A book moved or renamed on disk keeps its item and progress. One file moved out of a book, or a hard link to one, no longer takes the item with it.
  - New books are found one by one, also when a cover lies beside them in the author's folder, when the author's folder is a number such as `1984`, or when another folder name differs only where this one has `_` or `%`.
  - A change that arrives during a scan of the same library waits for it, so new books are no longer added twice. Its task stays in the list until then.
  - One bad file no longer blocks every later change until a restart.
- One broken file or folder no longer ends the whole scan. It is logged and skipped, and tried again at the next scan (#5349).
- A book or podcast whose files were moved into a new folder keeps its item and progress (#5379). An unrelated new book no longer takes over the item and progress of a deleted one.
- Files that were replaced or renamed are recognised by their path, so broken file entries repair themselves at the next scan (#4415, #5020, #5568).
- Chapters: a book with an intro without chapters keeps the chapters of the other files (#5847), and title tags name the chapters even when one equals the book title (#5639). Existing books change at their next scan.
- New books are marked as explicit or abridged from their audio tags (#5250). An explicit book is hidden from users who may not see explicit content. Books already in the library keep their values.
- Series are also read from the tags `MOVEMENTNAME` and `MOVEMENT` (#2471), dates in the form `YYYYMMDD` are understood (#5192), `.nfo` files with accented letters that are not UTF-8 are read correctly (#4731), and OPF files with other prefixes work (#5728).
- A replaced cover image shows at once instead of the old one (#5438). An existing cover is never overwritten by one from an ebook.
- An ebook you made supplementary stays so after a rescan (#4874).
- The duration of a book counts only its enabled tracks (#5311).
- Scans on network storage are faster (#5808), and an ffprobe that hangs is ended after 10 minutes (#5843). When ffprobe was ended for lack of memory, the log says so (#5750).

## Podcasts

- A download that breaks off is a failed download. Its partial file is removed and the queue goes on (#5043, #4820, #1977).
- Downloads and covers follow redirects between http and https (#5230, #5517).
- Feeds with an unescaped `&` work (#4803), `itunes:summary` is used when there is no description (#5541), and spaces around titles are removed (#4796).
- Downloaded episodes carry the podcast's author as album artist (#5886) and dates in ISO form (#4453).
- Long Chinese, Japanese or Korean titles no longer fail on download, upload or when a podcast is added (#4121).
- A podcast schedule no longer stops for good after its last podcast was removed during a check (#5090).
- OPML import keeps the explicit flag, and a podcast without a usable title is refused instead of getting the library folder as its own.
- Users no longer get the download events or queue entries of podcasts they may not open. The tasks of downloads and podcast imports still go to every user, as before.
- A library scan during a download no longer adds the half file, or the same episode twice.
- Deleting a podcast ends its queued downloads. Before, its folder came back.

## Audio tools and streaming

- Encoding to m4b and embedding metadata never overwrite your only copy: every original that is replaced is backed up first, no backup replaces an older one, and a cancel during the last step is ignored. The item cache therefore grows until you purge it.
- Embedding replaces the file as a whole. The file gets a new inode, so hard links to the old file keep the old content.
- An encode killed for lack of memory ends as failed instead of running for ever in the list. A stream then ends with an error instead of waiting.
- Files with more than 255 chapters show all of them in players such as VLC (#4505). A player that reads only the older chapter list shows none.
- `codec`, `bitrate` and `channels` of an encode accept only plain values.
- A scan during an embed no longer adds the temporary file as a track. Temporary files now start with a dot.

## Backups, notifications and mail

- An uploaded backup that is broken no longer destroys a good one of the same name.
- A failed restore leaves your data as it was. When the database was restored but a part, such as an image, was not, the message says which.
- A restore is refused while a scan, download, encode, embed or quick match runs.
- A restore keeps the original audio files that an encode or embed left in the item cache. Before, it deleted them.
- Schedules, watched folders, shares and the OpenID settings follow the restored data without a restart.
- If the backup folder named in the backup cannot be used on this machine, the current one stays.

## Progress and playback

- Marking an item as unfinished with a position keeps that position; the percentage follows a position sent alone, and 100 % as the finish threshold works (#5844, #5468).
- The first offline sync of a book keeps the time of listening (#5701). An app can no longer replace a book's duration with a wrong one (#5471).
- Two requests at once no longer create two progress entries (#3845).
- Bookmarks of a deleted item can be removed (#5495).
- For authors of apps: `GET /api/me/progress?libraryItemId=<id>` answers only the progress of that item, for a podcast of all its episodes (#5276). Without the parameter the answer is the whole list, as before.

## Web client

- The player stops when you log out or your login expires. Before, the audio went on.
- Logging out with OpenID auto launch no longer logs you in again (#5313).
- Links to other sites open in a new tab (#4560).
- Comic pages are sorted folder by folder (#5011). A saved page number can point to another page in some archives.
- The home page no longer says "Library is empty" for a full podcast library with nothing new (#5818).
- The match form keeps your input while episodes download (#3502), and always offers the subtitle (#5770).
- Batch download is offered to everyone with the download permission (#5673). The session list's user filter also covers open sessions (#5766).
- A new podcast is preset as explicit whatever the spelling of the feed's flag.

## Search, lists and metadata

- `%` and `_` in a search are plain characters (#5685).
- "Not Started" no longer lists ebooks you are reading (#5525).
- Books without a series number come last (#5008).
- A playlist's description can be cleared (#4824).
- Open Library searches give up to 10 results and are no longer refused for too many requests (#5048). An ASIN in brackets in the title is looked up (#5729).
- Covers from servers that send no content type can be used (#4805).

## Network and security

- Downloads work on networks with a broken or missing IPv6 (#5827, #5431) and with NAT64 (#5288). A host name with a private address among its addresses is refused.
- Covers and files with a `%` in their path work behind nginx with `USE_X_ACCEL` (#5420, #5258).
- Mobile redirect addresses of the form `com.example.app:/path` are accepted (#5717). Addresses such as `javascript:` or `file:` are refused. A stored list that holds one keeps working but cannot be saved again.
- A user who is deactivated or deleted is disconnected at once. Before, they went on receiving live updates.
- Live updates about authors, series, items and libraries go only to users who may open the library.
- The address of an RSS feed is shown only to users who may open everything in it.
- An admin with limited access can no longer scan or match items they may not see (#5423).
- An uploaded file, a feed or a single request can no longer stop the server in the many ways listed in the porting files: crafted epub, zip, audio and metadata files, folder names, and bad feed addresses.
- `docker stop` ends the server cleanly within 10 seconds: running scans, downloads and encodes are stopped and no ffmpeg process stays behind. Work that needs longer is cut off; the original audio files are then in the library or in the item cache.
