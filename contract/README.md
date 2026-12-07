# @abs/contract

Parity suite: the same HTTP requests run against the legacy and the new server, each on its own copy of one fixture, and the responses are diffed.

## Fixture

`bun contract/fixtures/build.ts` drives the legacy server over HTTP, so the DB is exactly what legacy produces. Needs `cd legacy && npm ci && npm run build:server` first, plus:

```sh
FFMPEG_PATH=/abs/path/ffmpeg FFPROBE_PATH=/abs/path/ffprobe bun contract/fixtures/build.ts
```

Output (committed): `fixtures/media/` (tiny generated media), `fixtures/data/{config,metadata}`, `fixtures/api-key.json`. Counts: 5 users, 2 libraries, 4 library items (3 books, 1 podcast with 2 episodes). Media is generated only when missing, so committed bytes stay stable.

Users and passwords are in `fixtures/users.ts` (`root`, `admin`, `user`, `restricted` = book library only, `guest`). The API key (`contract-key`, owned by `admin`) is in `fixtures/api-key.json`; its token is only shown at creation, so the builder rewrites the file each run.

### Test-only secrets
The fixture DB keeps the `tokenSecret` legacy generated. It must: the saved API key and legacy-issued tokens only verify with it. All passwords, the secret and the API key are test-only. Never reuse them.

### Build roots
Legacy stores absolute paths in the DB: the media root (also `fixtures/data/media-root.txt`) plus the config and metadata dirs it ran with (e.g. `serverSettings.backupPath`). All three are recorded in `fixtures/data/build-roots.json`, which `FIXTURE_BUILD_ROOTS` (`fixtures/roots.ts`) reads, so the harness works whatever OS built the committed fixture. Legacy scans with realpath, so the media root must be symlink-free at build time (macOS `/tmp` is not).

The harness copies `fixtures/media` and `fixtures/data` to temp dirs and rewrites EVERY recorded prefix (media, config, metadata) in every TEXT column of its temp DB copy, for both servers, before starting either one. A root is only matched at a path boundary: followed by `/`, a quote, whitespace, other punctuation or the end of the text, never by a name character (`/x/config` does not match `/x/config2`, `/x/config-old` or `/x/config.bak`). The `<CONFIG>`/`<METADATA>` placeholders below use the same rule. Never run against `fixtures/data` in place.

### Rebuilding the fixture (Linux and macOS)
Only needed when the fixture's content must change; the committed one works on any OS. The builder runs legacy under `$CONTRACT_BUILD_TMP` (default `os.tmpdir()`), resolved with `realpath`, in `abs-contract-media/` and `abs-contract-build/{config,metadata}`. It recreates those two dirs, so point it at a base you don't mind it using.

```sh
cd legacy && npm ci && npm run build:server && cd ..
# Linux: /tmp is not a symlink, nothing else to set
FFMPEG_PATH=/abs/ffmpeg FFPROBE_PATH=/abs/ffprobe bun contract/fixtures/build.ts
# macOS: os.tmpdir() is /var/folders/... (a symlink), realpath turns it into /private/var/folders/...; or choose a base
CONTRACT_BUILD_TMP=/private/tmp FFMPEG_PATH=/abs/ffmpeg FFPROBE_PATH=/abs/ffprobe bun contract/fixtures/build.ts
```
It needs the `sqlite3` CLI. The roots it used are written to `data/build-roots.json`; commit that with the new DB. Check the printed counts (5 users, 2 libraries, 4 items, 2 episodes) and that `git status` shows only intended changes under `contract/fixtures`.

## Placeholders in compared output (for case authors)
Each server runs on its own temp copy of config and metadata, so their real paths differ by construction. Before comparing, `normalizeCaptured` (`src/compare.ts`) replaces each server's OWN config and metadata real paths with `<CONFIG>` and `<METADATA>` in textual bodies (JSON, `text/*`; on the raw text, before any parse), in all header values, and in DB snapshot values for `dbTables` (the longer root first). `allow` pointers and expectations therefore see `<CONFIG>/...` and `<METADATA>/...`, never the temp paths. Media is one shared copy, so media paths are compared as-is and have no placeholder.

## Body parity under `allow`
With `allow` set on a JSON response, if no allowed value actually differs the bodies must still be byte-identical (this catches number formatting, escapes, whitespace and integer-like key order that `JSON.parse` hides). Where an allowed value does differ, the rest is compared parsed and order-sensitive.


## Request details
`method` is any of GET, HEAD, OPTIONS, POST, PATCH, PUT, DELETE. Header names in a case's `headers` are case-insensitive. For an actor other than `anon` the runner adds `Authorization: Bearer <token>` unless the case sets its own `Authorization` (any casing): the case wins, so a case can send a bad or malformed one.

## Compared headers
`content-type`, `content-security-policy`, `referrer-policy`, `cache-control`, `location`, `content-disposition`, `www-authenticate`, `content-encoding`, every `access-control-*` header either side sent (exact values, after the placeholders), `etag` (presence only) and `set-cookie` (names, flags and `Max-Age` values; the `Expires` value is time-dependent and ignored, only its presence counts).

## Shutdown
`startServers().stop()` is idempotent: repeated and concurrent calls (a second Ctrl-C included) share one shutdown. Each child gets SIGINT, then SIGKILL after 5s; the temp dir is removed after the children exit. A server counts as started only when it logged `Listening on http://127.0.0.1:<port>` for the port the harness picked and answers `/healthcheck`, so a stranger that grabbed the port between probing and spawn can't be mistaken for it.
