# @abs/contract

Parity suite: the same HTTP requests run against the legacy and the new server, each on its own copy of one fixture, and the responses are diffed.

## Fixture

`bun contract/fixtures/build.ts` drives the legacy server over HTTP, so the DB is exactly what legacy produces. Needs `scripts/fetch-legacy.sh && cd legacy && npm ci && npm run build:server` first, the `sqlite3` CLI on `PATH` (the builder backs up the DB and runs its post-build checks with it), plus:

```sh
FFMPEG_PATH=/abs/path/ffmpeg FFPROBE_PATH=/abs/path/ffprobe bun contract/fixtures/build.ts
```

Output (committed): `fixtures/media/` (tiny generated media), `fixtures/data/{config,metadata}`, `fixtures/api-key.json`. Counts: 6 users, 2 libraries, 4 library items (3 books, 1 podcast with 2 episodes), 3 playback sessions, 1 device, 1 custom metadata provider, 2 collections, 2 playlists; settings rows `server-settings`, `notification-settings`, `email-settings`. Media is generated only when missing, so committed bytes stay stable.

Users and passwords are in `fixtures/users.ts` (`root`, `admin`, `user`, `restricted` = book library only, `guest`, `tagged` = tag `adult` hidden, no explicit content). The API key (`contract-key`, owned by `admin`) is in `fixtures/api-key.json`; its token is only shown at creation, so the builder rewrites the file each run.

### Fixture notes
- `user` has `accessExplicitContent: true`: `Book Solo` is explicit and `user`'s sessions and bookmarks are on it. `restricted` and `guest` therefore do not see `Book Solo`.
- The second collection is created with `Book Solo` and the book is removed again, because legacy refuses a collection without books.
- The e-reader device `Kindle` uses `availabilityOption: 'adminOrUp'` (legacy coerces any value outside `adminOrUp|userOrUp|guestOrUp|specificUsers` to it).
- `user`'s progress rows are created in ascending media item id, and the builder fails if rowid order differs from `mediaItemId` order. Legacy lists `mediaProgress` without an ORDER BY and the order depends on `ANALYZE` stats; the new server orders by `mediaItemId` on purpose (`server/porting/users-auth.md`, M2).

### Test-only secrets
The fixture DB keeps the `tokenSecret` legacy generated. It must: the saved API key and legacy-issued tokens only verify with it. All passwords, the secret and the API key are test-only. Never reuse them.

### Build roots
Legacy stores absolute paths in the DB: the media root (also `fixtures/data/media-root.txt`) plus the config and metadata dirs it ran with (e.g. `serverSettings.backupPath`). All three are recorded in `fixtures/data/build-roots.json`, which `FIXTURE_BUILD_ROOTS` (`fixtures/roots.ts`) reads, so the harness works whatever OS built the committed fixture. Legacy scans with realpath, so the media root must be symlink-free at build time (macOS `/tmp` is not).

The harness copies `fixtures/media` and `fixtures/data` to temp dirs and rewrites EVERY recorded prefix (media, config, metadata) in every TEXT column of its temp DB copy, for both servers, before starting either one. A root is only matched as a whole path: not glued to a name character (letters and digits in any script, `_ . ~ -`) on the right, and not preceded by one or by `/` (`/x/config` does not match `/x/config2`, `/x/configé`, `/x/config-old`, `/x/config.bak` or `/y/x/config`). An escaped name continuation counts as a name too, so `/x/config%C3%A9`, `/x/config%2Dold` and `\/x\/config\u00e9` are left alone. A `/` before a root blocks it, except after `file://` (`file:///x/config` is rewritten).

Root spellings that are rewritten (the new path is written the same way): as is; JSON-escaped slashes (`\/x\/config`); `encodeURI` (`/x/caf%C3%A9`); `encodeURIComponent` (`%2Fx%2Fconfig`); per-segment encoding that also escapes `& + , : ; = @ $` (`/x/my%26dir`); and lowercase-hex versions of the three percent-encoded ones (`%c3%a9`, `%2f`). A non-letter non-ASCII escape right after a root (`%E2%80%93` en dash, `%C2%A0` nbsp, an emoji, or the `\u` form of these) is treated as a name continuation and the root is left alone, while the raw character form is rewritten. Anything else (double-encoded, Windows `\` paths) is not rewritten and would show up as a diff. The `<CONFIG>`/`<METADATA>` placeholders below use the same rule. Never run against `fixtures/data` in place.

### Rebuilding the fixture (Linux and macOS)
Only needed when the fixture's content must change; the committed one works on any OS. The builder runs legacy under `$CONTRACT_BUILD_TMP` (default `os.tmpdir()`), resolved with `realpath`, in `abs-contract-media/` and `abs-contract-build/{config,metadata}`. It recreates those two dirs, so point it at a base you don't mind it using.

```sh
scripts/fetch-legacy.sh && cd legacy && npm ci && npm run build:server && cd ..
# Linux: /tmp is not a symlink, nothing else to set
FFMPEG_PATH=/abs/ffmpeg FFPROBE_PATH=/abs/ffprobe bun contract/fixtures/build.ts
# macOS: os.tmpdir() is /var/folders/... (a symlink); realpath turns it into /private/var/folders/..., so the default works too.
# To pick the base yourself (any existing or creatable dir):
CONTRACT_BUILD_TMP="$HOME/abs-contract-tmp" FFMPEG_PATH=/abs/ffmpeg FFPROBE_PATH=/abs/ffprobe bun contract/fixtures/build.ts
```
It needs the `sqlite3` CLI. The roots it used are written to `data/build-roots.json`; commit that with the new DB. Check the printed counts (6 users, 2 libraries, 4 items, 2 episodes, 3 playback sessions, 1 device, 2 collections, 2 playlists) and that `git status` shows only intended changes under `contract/fixtures`.

## Placeholders in compared output (for case authors)
Each server runs on its own temp copy of config and metadata, so their real paths (and ports) differ by construction. Before comparing, `normalizeCaptured` (`src/compare.ts`) replaces, for each server, its OWN real paths and origin with placeholders in textual bodies (JSON, `text/*`; on the raw text, before any parse), in all header values, and in DB snapshot values for `dbTables` (the longer root first):

- `<CONFIG>`, `<METADATA>`: the server's config and metadata dirs.
- `<MEDIA>`: the server's media copy. A read-only pair shares one copy; each isolated group (`mutates`, `env` or `setup`; a `pairGroup` of such cases is one group) gives each server its own copy of `fixtures/media`, made with mtimes preserved (so `last-modified` and file ETags match) and rewritten into that server's DB copy like the other roots. So a case that changes media files cannot affect the other server, and `files` (below) has two copies to compare.
- `<ORIGIN>`: `http://127.0.0.1:<port>` of the server that answered (the other server's port is left alone), for URLs a server builds from the request, such as an RSS feed's links or a `location`.

All fixture copies (media, config, metadata) preserve timestamps, so files served from `<METADATA>` (author images, item metadata) carry the same `last-modified` on both servers. `allow` pointers and expectations see the placeholders, never the temp paths. A `Content-Length` that matched the raw body is recomputed for the normalized body (a placeholder is shorter or longer than the path it replaces); a HEAD's length is left as sent, so a HEAD case on a route whose body contains a temp path would differ by construction: don't write one, use the GET case.

## Rate-limit headers
`ratelimit-policy`, `ratelimit-limit` and `ratelimit-remaining` are compared exactly (express-rate-limit 7.5.1, `standardHeaders: true`, i.e. draft-6). `ratelimit-reset` and `retry-after` count down in real time and depend on when each server saw its first hit, so they go through the named `SECONDS_LEFT_HEADERS` rule in `src/compare.ts`: both sides must send them, as a whole number of seconds, and the value is not compared. Only `/login` carries these headers. The exact `ratelimit-remaining` comparison relies on both servers getting the same request sequence: read-only cases share one server pair and run in file order, and each mutating case gets fresh servers. A case that sends a failed `/login` to one server only, or depends on case order, shows up as a confusing `legacy: 39 / next: 40`.

## Body parity under `allow`
With `allow` set on a JSON response, if no allowed value actually differs the bodies must still be byte-identical (this catches number formatting, escapes, whitespace and integer-like key order that `JSON.parse` hides). Where an allowed value does differ, the rest is compared parsed and order-sensitive.

## Case fields beyond the request
- `{{accessToken}}` / `{{refreshToken}}` in `path`, `headers` or `body`: the tokens the `as` actor got from this server at login (they differ per server, so a case can't hold them literally). A mutating case gets fresh servers and fresh logins, so a refresh token is not already rotated.
- `env: { NAME: 'value' }`: environment variables for both servers in this case (`ALLOW_CORS`, `ALLOW_IFRAME`, `BACKUP_PATH`, ...), on top of the harness's own. The harness's variables (`PORT`, `HOST`, `CONFIG_PATH`, `METADATA_PATH`, `ROUTER_BASE_PATH`, `NODE_ENV`, `SKIP_BINARIES_CHECK`, `CLIENT_DIST_PATH`) cannot be set; the run fails if a case tries.
- `setup: [{ method, path, as, body?, headers? }]`: requests sent to both servers, in order, after login and before the case, e.g. a `PATCH /api/settings` that turns local auth off or sets `allowedOrigins`. A status >= 400 fails the run (the case is broken, the servers are not necessarily different).
- A case with `env` or `setup` gets a fresh server pair, like a `mutates` case, so it cannot leak settings into the shared read-only pair. Both fields are run by `runGroups` in `src/run.ts`.
- `pairGroup: 'name'`: isolated cases with the same name share one fresh server pair and run in file order, instead of a pair each (a pair costs seconds, so use it for cases that compose: create, then read it back, then delete). The author asserts they compose: later cases see the state earlier ones left. Members must have the same `env`. A read-only case ignores it.
- `files: ['<MEDIA>/Book 1/part1.mp3', '<METADATA>/items/x/metadata.json']`: after a `mutates` case (`files` without `mutates` fails the run), each path is compared on the two servers' own copies: existence first, then bytes. Entries must start with `<MEDIA>/` or `<METADATA>/`.
- `headerMasks: { location: 'state=[^&]+' }`: header name (any case) to a regex source; matches in that header's value become `<MASKED>` on both sides before comparing. For a random value inside a compared header (the OIDC `state` in a `location`). The name must be a header compared by value (not `set-cookie`, `etag` or the seconds headers), else the run fails. Give each entry a reason comment, like `allow`.
- `bodyMasks: ['<lastBuildDate>[^<]*</lastBuildDate>']`: regex sources applied to a non-JSON text body (XML, HTML, plain text) on both sides before comparing; matches become `<MASKED>`. For a value legacy computes per request. Give each entry a reason comment, like `allow`.
- `dbMasks: { libraryItems: ['"ino":"\\d+"'] }`: table name to regex sources applied to that table's string column values on both sides before the `dbTables` comparison; each match becomes `<MASKED>`. For values that differ by construction between the two servers' media copies (inodes and file times inside `libraryFiles`, `audioFiles`, `ebookFile`, `audioFile` JSON). A table must also be in `dbTables`, and the case must be `mutates` with `dbTables`, else the run fails before any server starts. Give each entry a reason comment, like `allow`. Socket cases take it too.
- `capture: { sid: '/id' }`: name to a JSON pointer into this case's response body. Each server's own value is saved and `{{var:sid}}` in the `path`, `headers` or `body` of a later case on the same server pair (a `pairGroup`, or the shared read-only pair) becomes that server's value: for ids a server makes up, such as a playback session id that later cases sync and close. A missing value, or a body that is not JSON, fails the run.
- `{{stubOrigin}}` in `path`, `headers`, `body` or a `setup` request: the stub server's origin (below).
- `{{media}}` in `path`, `headers`, `body` or multipart fields: that server's own media root (each server has its own copy), for a request that names a media file, such as `PATCH /api/items/:id/cover`.
- `{{setup.<n>.<key>…}}` in `path`, `headers`, `body` or a later `setup` request: the string or number at that key path (dot-separated; array indexes are keys) of the JSON body this server answered to the case's setup request `n` (from 0). Each server fills it from its own answer, so a random id one setup request created (`{{setup.0.provider.id}}`) can be named in the case. A missing request, key or a non-scalar value fails the run.
- `multipart: { fields: { library: '<id>' }, files: [{ field: '0', filename: 'a.mp3', content: 'bytes' }] }`: sends a `multipart/form-data` body instead of `body` (uploads); `fetch` sets the content type with its own boundary. Field values take the placeholders `body` takes; an array value (`{ title: ['a', 'b'] }`) sends the field once per entry.
- `contentBase64` on a multipart file, instead of `content`: the part is sent as those decoded bytes (`content` is UTF-8 only), for binary uploads such as a backup zip: `{ field: 'file', filename: 'b.audiobookshelf', contentBase64: '...' }`.
- `repeat: n`: the request is sent n times and only the last response is compared (rate limit cases; pair with `mutates`, since the limiter's counter outlives the case).

## Request details
`method` is any of GET, HEAD, OPTIONS, POST, PATCH, PUT, DELETE. Header names in a case's `headers` are case-insensitive. For an actor other than `anon` the runner adds `Authorization: Bearer <token>` unless the case sets its own `Authorization` (any casing): the case wins, so a case can send a bad or malformed one.

## Compared headers
`content-type`, `content-security-policy`, `x-content-type-options`, `x-powered-by` (so that its absence is compared: legacy disables it), `referrer-policy`, `cache-control`, `location`, `content-disposition`, `www-authenticate`, `content-encoding`, `vary`, `allow`, every `access-control-*` header either side sent (exact values, after the placeholders), `etag` (presence only), `accept-ranges`, `content-range`, `last-modified`, `content-length`, `x-accel-redirect` and `set-cookie` (names, flags and `Max-Age` values; the `Expires` value is time-dependent and ignored, only its presence counts). The named cookies in `IGNORED_COOKIES` (`src/compare.ts`, each with its reason) are dropped from both sides first: `connect.sid`, the express-session id legacy's passport sets on `/login` and `/logout`, which the rewrite does not have (spec section 5; legacy never authenticates `/api` with it), and `oidc_session`, the signed cookie that replaces it for OIDC state (spec section 5.2; legacy never sets it). It is ignored by exact name, so a missing or changed `refresh_token` is still a diff. Add to that map only for a cookie the spec drops on purpose, with a reason.

A missing header on one side is a difference for each of the exact ones; `etag` stays presence-only.

## Running
`bun contract/src/run.ts [--case <substring>] [--shard <i>/<n>]`. `--case` keeps the cases whose name contains the text; `--shard 2/4` runs the second of four slices. Run groups, not cases, are split (a group is the shared read-only pair, one isolated case, or one `pairGroup`), by a stable hash of the group's first case name, so a group always lands in the same shard; the two options combine (filter first). A shard with no group exits 0. CI runs the four shards as a matrix (`contract` job in `.github/workflows/ci.yml`).

## Running against images
`CONTRACT_NEXT_IMAGE` and `CONTRACT_LEGACY_IMAGE` name the Docker images to start instead of the source trees; each works alone, unset means the source tree. The images must exist (`--pull never`).

```sh
docker build -t abs-next .
docker build -f contract/legacy.Dockerfile --build-arg NEXT_IMAGE=abs-next -t abs-legacy contract
CONTRACT_NEXT_IMAGE=abs-next CONTRACT_LEGACY_IMAGE=abs-legacy bun contract/src/run.ts
```

- `legacy.Dockerfile` puts released legacy 2.38.0 on the new image, so both servers use one ffmpeg. With another ffmpeg on one side (the released legacy image, or a local source tree), resized images, mp3 durations and the cases that show them differ. With only one server in a container on a Mac, its inode numbers are shorter and birth times are 0, so four `podcasts: create…` cases differ in `content-length`, and `filesystem: root` lists another `/`.
- A container runs as you, on the host's network, with the run's temp root mounted at the same path, so ports, stub origins and the paths in the database mean the same inside and outside. It gets only the harness's and the case's environment; `SOURCE=docker` and the host's time zone go to both servers, since answers show them.
- Containers are named `abs-p5-contract-<uuid>`. A watchdog process removes one when the harness ends in any way, SIGKILL included, also while the container is still being made (the temp root then stays, as it does without images).
- On macOS the host network must reach the Mac's loopback both ways. OrbStack does.

## Rollback check
`bun contract/src/rollback.ts` exits 0 when it is safe to go back to legacy 2.38.0 after the new server has used a database. It takes about 4 to 5 minutes and uses the same two variables; use the released image for legacy (`ghcr.io/orhanveli/audiobookshelf:2.38.0`, pull it first).

1. The new server gets every mutating case (`src/replay.ts`), except those that delete a library, item, user or API key of the fixture, or the only folder of its book library. They run on one database; after each group the logins, permissions, sign-in methods and API key are put back, because every other case needs them (step 4 checks changes of those). A case that is refused there, or answers 2xx but writes nothing (`updatedAt` alone does not count), while it writes on a fresh server, runs again with its group on the next copy of the fixture, until each such case has written in one database (10 today, most of them because a book can be shared only once). The run prints these cases and fails when one writes nowhere, answers 5xx where a fresh server does not, or when a fresh server refuses another set of cases than `src/refused.txt`.
2. On copies of each of these databases, legacy answers the read-only cases like the new server: every GET, HEAD, OPTIONS and socket case, and those with their own `env` or `setup`. `KNOWN` in `src/known.ts` lists the accepted differences with their reasons; the run prints how often each occurred.
3. On each database: legacy opens it and writes progress, a playlist and a setting; the new server opens it again; legacy restores the backup the new server made.
4. On one more database the new server saves a full OpenID configuration, a limited user, another type, an inactive user and an inactive key. Nothing is put back: both servers must let the same logins and keys in, with the same rights and sign-in methods, and step 3 follows.
5. With the journal in WAL mode, legacy is killed after its writes and the new server opens the data with the unmerged `-wal` file; then the other way round.

After every step a full dump of all tables is compared with the one before: no row may be gone or changed, except what `OWN_WRITES` lists and what the step writes itself. A server that is killed at a stop, or exits with an error, fails the check.

| Proves | Does not prove |
|---|---|
| Each case that writes on a fresh server has written in a database that legacy then opened | That it wrote all it writes on a fresh server: one changed table is enough, and a write that lands after the answer may be counted for the next case |
| No row or column is lost or changed, both ways and after a restore | That files on disk (covers, audio, caches) are the same: they are not compared |
| Legacy gives the same answers about this data | The same for writes that are refused or empty on the fixture, and for the `tools: … hidden item (403)` cases: on changed data they write, a moment apart on the two servers |
| Rows of a sorted list show the same sort values in the same places | The order for sorts whose value the answer does not show (`UNSEEN_SORTS`), and of lists without a sort |
| Cut pages and searches hold only rows the other server has too | Which of the unordered rows are on the page |
| Legacy reads tags that are text | `GET /api/tags` with a tag that is not text beside another tag: legacy exits, on its own databases too (`admin.md`), so that read is left out there |
| Images have the same format and dimensions | That they show the same picture: the two images have different ffmpeg versions, so the bytes differ |
| The fixture's kinds of data | Real libraries: size, age and hand-edited rows |

The contract suite compares the refused writes, the exact orders and the deletions on the fixture.

## Case discovery
`cases/index.ts` loads every `cases/*.ts` (not `index.ts`, not `pending/`) in file-name order; each file exports `cases: ContractCase[]`. Adding a case file registers it, there is no list to edit. `cases/pending/` is never loaded: it holds the cases of intended deviations, which differ from legacy on purpose (rows in `server/porting/*.md`).

## Socket cases
A socket case (`SocketCase` in `src/types.ts`) drives Socket.IO clients against both servers and compares what each client received. `sockets/index.ts` loads every `sockets/*.ts` but itself in file-name order; each exports `socketCases: SocketCase[]`. Socket cases join the run after the HTTP cases: same `--case` (substring of `name`, which starts `sockets: `) and `--shard`, same isolation (`mutates`, `env`, `setup` and `pairGroup` mean what they mean for HTTP cases; a read-only socket case runs on the shared read-only pair, after every HTTP case), same `dbTables` / `dbMasks` comparison after a mutating case.

Fields:
- `clients: { admin: { as: 'admin' }, c: { as: 'root', mount: 'root', transport: 'polling' } }`: named clients. `mount` is `'base'` (`/audiobookshelf/socket.io/`, the default) or `'root'` (`/socket.io/`); `transport` is `'websocket'` or `'polling'` (only that one, no upgrade), default the client's own (polling, then upgrade). `authToken` replaces the actor's access token in the `auth` event (`'{{refreshToken}}'`, `'garbage'`, `'{{var:x}}'`). An `anon` client never sends `auth`.
- `steps`, in order: `{ connect: 'c' }` (connects, then, unless `anon`, emits `auth` with the token); `{ client: 'c', emit: 'ping', args: [...] }`; `{ client: 'c', waitFor: 'init', timeoutMs: 5000 }` (waits for the next not yet awaited `init` on that client, so a second `waitFor: 'init'` after a re-auth waits for the second one); `{ http: { method, path, as, body? } }` (sent to the same server, response not compared); `{ disconnect: 'c' }`; `{ sleep: 500 }` (to show that nothing arrives). Placeholders (`{{accessToken}}` of the emitting client's actor, `{{var:x}}`, `{{stubOrigin}}`, `{{media}}`, `{{setup.<n>.<key>…}}` from the case's own `setup` on that server) are filled in `emit` args, `authToken` and `http` steps as in HTTP cases.
- `record: { c: ['init'] }`: the events kept per client (default every event the server emits; the engine's own `connect` / `disconnect` are never recorded).
- `settleMs` (default 300): wait after the last step before the transcript is taken. Then every client is disconnected and the harness waits `settleMs` again, so no socket leaks into the next case.
- `allow: ['/c/0/args/0/usersOnline/0/lastSeen']`: JSON pointers into the transcript, `/<client>/<index>/args/<n>/...` (for `dbTables`, `/<table>/<row>/<column>`). A payload value legacy fills from the wall clock (`lastSeen`, `updatedAt`) is allowed this way, with a reason comment. Both pointer forms share the one list, so a client may not be named like a `dbTables` table (the run fails: its pointers would mask the other comparison too).

The transcript per client is `{ event, args }[]` in arrival order, with the same root placeholders as responses (`<ORIGIN>`, `<CONFIG>`, `<METADATA>`, `<MEDIA>`), compared parsed (key order counts). A `waitFor` that times out on the new server is a diff of kind `socket`; on legacy it fails the run, because the case expects something legacy never sends.

An area adds its cases in `contract/sockets/<area>.ts`.

A case that shows "nothing arrives" proves only what it can tell apart: `sockets: cancel_scan: from a user, nothing emitted` cannot tell the admin gate from no gate (with no scan running an admin's cancel emits nothing too), so the gate itself is pinned by `sockets: cancel_scan: from a user does not cancel a running scan`, with the same cancel from an admin beside it. Pair such a case with a positive control where one exists (`set_log_listener: valid level gets the log line` next to `invalid level ignored`).

## Actors
`root`, `admin`, `user`, `restricted`, `guest`, `tagged`, `apikey` and `anon`. Every actor with an entry in `FIXTURE_USERS` logs in once per server (`tagged`'s user is added with the fixture extension). A selected case whose actor has no token fails the run with `no fixture credentials for actor "<actor>"`; it is never sent anonymously.

## Stub server
Remote resources a route fetches (podcast feeds, cover URLs, a custom metadata provider, the OIDC provider) come from `stubs/`. Each `stubs/<area>.ts` exports `routes: Record<string, (req: Request) => Response | Promise<Response>>` with keys `'GET /<area>/path'`: the path starts with `/<area>/`, `<area>` being the file name (`index.ts` is the loader). Files are discovered like cases; the loader throws on a key outside its module's prefix and on a duplicate. Keys match the path exactly (no params). The stub starts once per run when any selected case's `path`, `headers`, `body` or `setup` contains `{{stubOrigin}}` (there is no flag), and `{{stubOrigin}}` becomes `http://127.0.0.1:<port>`. It is the same string for both servers, so it is not a placeholder in the output.

## Server environment
A server only gets `PATH`, `HOME`, `TMPDIR`, `LANG`, `LC_ALL`, `FFMPEG_PATH`, `FFPROBE_PATH`, `NUSQLITE3_PATH` and `SQLITE_CUSTOM_LIB_PATH` from the ambient environment, plus a case's own `env` and the harness's own settings (`NODE_ENV=production`, `PORT`, `HOST`, `CONFIG_PATH`, `METADATA_PATH`, `ROUTER_BASE_PATH`, `SKIP_BINARIES_CHECK`, `CLIENT_DIST_PATH` naming a folder that does not exist, unless the caller passes `clientDist`). An ambient `ALLOW_CORS`, `ALLOW_IFRAME`, `BACKUP_PATH`, `JWT_SECRET_KEY` etc. therefore can't change a run (`serverEnv` in `src/servers.ts`).

## Shutdown
`startServers().stop()` is idempotent: repeated and concurrent calls (a second Ctrl-C included) share one shutdown. Each child gets SIGINT, then SIGKILL after 12 s (the new server's own limit is 10 s); the temp dir is removed after the children exit. A server counts as started only when it logged `Listening on http://127.0.0.1:<port>` for the port the harness picked and answers `/healthcheck`, so a stranger that grabbed the port between probing and spawn can't be mistaken for it.
