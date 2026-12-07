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

### Media root
Library folder paths are stored in the DB under `FIXTURE_MEDIA_ROOT_AT_BUILD` (`fixtures/users.ts`, also `fixtures/data/media-root.txt`). Legacy scans with realpath, so the build root must be symlink-free (macOS `/tmp` is not). The harness (Task 6) copies `fixtures/media` to a temp dir and rewrites that prefix in every TEXT column of its temp DB copy before starting either server. Always run against copies of `fixtures/data`, never in place.
