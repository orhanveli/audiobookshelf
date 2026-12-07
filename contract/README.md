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
Legacy stores absolute paths in the DB: the media root (`FIXTURE_MEDIA_ROOT_AT_BUILD`, also `fixtures/data/media-root.txt`) plus the config and metadata dirs it ran with (e.g. `serverSettings.backupPath`). All three are recorded in `FIXTURE_BUILD_ROOTS` (`fixtures/users.ts`) and `fixtures/data/build-roots.json`. Legacy scans with realpath, so the media root must be symlink-free at build time (macOS `/tmp` is not).

The harness (Task 6) copies `fixtures/media` and `fixtures/data` to temp dirs and rewrites EVERY recorded prefix (media, config, metadata) in every TEXT column of its temp DB copy before starting either server. Never run against `fixtures/data` in place.

Rebuilding on Linux needs those `/private/tmp` dirs created (or the constants changed).

## Placeholders in compared output (for case authors)
Each server runs on its own temp copy of config and metadata, so their real paths differ by construction. Before comparing, `normalizeCaptured` (`src/compare.ts`) replaces each server's OWN config and metadata real paths with `<CONFIG>` and `<METADATA>` in textual bodies (JSON, `text/*`; on the raw text, before any parse), in all header values, and in DB snapshot values for `dbTables` (the longer root first). `allow` pointers and expectations therefore see `<CONFIG>/...` and `<METADATA>/...`, never the temp paths. Media is one shared copy, so media paths are compared as-is and have no placeholder.

## Body parity under `allow`
With `allow` set on a JSON response, if no allowed value actually differs the bodies must still be byte-identical (this catches number formatting, escapes, whitespace and integer-like key order that `JSON.parse` hides). Where an allowed value does differ, the rest is compared parsed and order-sensitive.

