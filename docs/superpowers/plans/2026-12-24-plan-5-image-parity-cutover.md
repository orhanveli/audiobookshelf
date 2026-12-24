# Plan 5: Docker image, parity sweep, rollback check, cutover

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One Linux image (amd64 and arm64) runs the new server with the new client, is proven equal to legacy 2.38.0 and safe to roll back from, and is ready for the owner to test and release as `v2.39.0`.

**Architecture:** The Bun server serves `client/dist` after all its other routes. A multi-stage `Dockerfile` at the repo root builds both. The existing contract harness gets a switch to start either server from an image, so the parity and rollback checks run against what is shipped. `legacy/` leaves the tree in the last task; the tests that compare with it fetch it from the tag `v2.38.0`.

**Tech Stack:** Bun 1.4.5, Hono, Docker buildx, Alpine (musl), GitHub Actions, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-07-stack-modernization-design.md` (§5.5, §5.5.1, §5.6, §5.7). Carried items: "Carried from Plan 1/2/3/4" in `2026-12-07-modernization-roadmap.md`.

## Global Constraints

- Linux Docker is the only deploy target; no macOS-specific code; paths come from env or config.
- Base image `oven/bun:1.4.5-alpine@sha256:da816670775f4c2b4e990b6b1847cf5540dcdc721a42033dd331ce7a88ba6a3b`. Every download in the image is checked against a sha256 written in the `Dockerfile`.
- Same volumes (`/config`, `/metadata`), port (80) and env names as the legacy image. Runs as root, as today.
- HTTP API and Socket.IO protocol stay compatible; no database schema change; the legacy 2.38.0 image must open a database the new server has used.
- `bun install --production --omit=peer --frozen-lockfile` for the runtime dependencies.
- No credentials in URLs, no secrets or personal data in the image, the repo or the CI logs.
- Server version is `2.39.0`.
- Owner only, always ask: merge to `master`, tags, releases, GHCR visibility, **and any push of an image to GHCR** (a published image is public).
- Every review finding is fixed, Minors and Nits included. Agents run visibly in Herdr, one writer per worktree.
- Containers, images and volumes made by a task are named `abs-p5-*` and removed by it. Never touch others; no `docker system prune`.

## Review Focus

1. A PC or NAS processor without AVX2 (common Celeron and Atom models): the default x64 Bun stops with "illegal instruction". The image must start there (Task 2).
2. A missing script file or an unknown API path answered with `index.html` and status 200: the app breaks in confusing ways after an update, and API clients read HTML as success. Both stay errors (Task 1).
3. An existing 2.38 installation with files owned by root or by another user, and a database in WAL mode: starts, keeps every row, and can go back (Tasks 2 and 6).
4. `docker stop` in the middle of a scan, download or encode: ends within 10 s with exit code 0, no original audio lost, and the next start is clean (Task 4).
5. A browser that still has the legacy app installed (old service worker): shows the new app after one reload, served by the Bun server itself, not by Vite (Task 5).

## Rulings

- **P5-R1** Task order differs from spec §5.7 in one point: the removal of `legacy/` is prepared on its own branch (`modernize/p5-cutover`) before the owner's test, and merged after it. The image never contains `legacy/`, so the tested image does not change. Cost if wrong: one branch is rebuilt.
- **P5-R2** After cutover the tests that compare with legacy (67 test files and the contract suite) keep working: `scripts/fetch-legacy.sh` unpacks the tag `v2.38.0` into the git-ignored `legacy/`. `legacy/{server,client,test}` and the top-level files are identical to that tag today. Freezing thousands of answers as files would be large and could go stale unseen. Cost if wrong: the suite is retired later, when features make the two servers differ on purpose.
- **P5-R3** The amd64 image uses Bun's `linux-x64-musl-baseline` build. It runs on every x64 processor. Found in Task 2: the pinned base image already contains exactly that binary, so there is no separate download; check it again when the base image changes. Cost if wrong: slightly slower vector code on newer processors; one build stage.
- **P5-R4** No `HEALTHCHECK` in the image (upstream #5653 suggests one): some hosts restart "unhealthy" containers, and `HOST=unix/...` would always fail. The compose example in the documentation shows one. Cost if wrong: one line.
- **P5-R5** `CLIENT_DIST_PATH` is a new optional variable (default `<app root>/client/dist`). The contract harness needs it to stay independent of a local build. Cost if wrong: one variable.
- **P5-R6** Apprise may keep reaching private addresses (owner, 2026-12-24).

## Order and branches

Sub-branches of `feat/modernize-stack`, merged when reviewed and green.

| Wave | Tasks | Branch |
|---|---|---|
| 1 | 1, 7 in parallel | `modernize/p5-client-serving`, `modernize/p5-deps` |
| 2 | 2, then 3 | `modernize/p5-image` |
| 3 | 4, 5, 6 in parallel | `modernize/p5-image-checks`, `modernize/p5-e2e`, `modernize/p5-parity` |
| 4 | 8, then 9 | `modernize/p5-docs`, `modernize/p5-cutover` |
| Gate | final review, owner test, merge, release | owner's word |

---

### Task 1: The server serves the client

**Files:**
- Create: `server/src/routes/client.ts`, `server/test/http/client.test.ts`
- Modify: `server/src/app.ts` (mount last, before `notFound`), `server/src/config.ts`, `contract/src/servers.ts` (`serverEnv` sets `CLIENT_DIST_PATH` to a folder that does not exist), `server/PORTING.md` (deviation row), `server/src/http/not-found.ts` (its comment says there is no client dist)

**Interfaces:**
- Produces: `clientRoutes(deps: AppDeps): Hono<AppEnv>`; `AppConfig.clientDistPath: string` from `CLIENT_DIST_PATH`, default `join(APP_ROOT, 'client/dist')`.
- Consumes: `sendFile` (`server/src/http/send-file.ts`), `notFound`, `APP_ROOT` (`services/admin/filesystem.ts`).

Rules, in this order, for `GET` and `HEAD` only:

1. A request under `api`, `hls`, `public`, `feed`, `auth`, `socket.io`, or to `init`, `status`, `ping`, `healthcheck`, `logout` (whole first segment) is never answered by the client: `notFound` as today.
2. The decoded path names a file inside `clientDistPath` (checked after `resolve`; no dot files; a path that does not decode counts as not found): `sendFile`. The base path itself is `index.html`.
3. Nothing under `assets/` falls back: 404.
4. Otherwise `index.html` when `Accept` contains `text/html`, or the last segment has no `.` (monitors send `*/*` to `/login`, which legacy answers with 200).
5. No `clientDistPath` folder: 404 as today, and one warning at start.

- [ ] **Step 1: Write the failing tests** with a temporary dist (`index.html`, `assets/app-1.js`, `sw.js`, `manifest.webmanifest`, `libarchive/wasm-gen/libarchive.wasm`, `.secret`) and a file beside it:

| Request (base `/audiobookshelf`) | Accept | Expected |
|---|---|---|
| `/`, `/audiobookshelf`, `/audiobookshelf/` | `*/*` | 200 `index.html`, `cache-control: public, max-age=0` |
| `/audiobookshelf/item/abc`, `/item/abc` | `text/html` | 200 `index.html` |
| `/audiobookshelf/login` | `*/*` | 200 `index.html` |
| `/audiobookshelf/assets/app-1.js`, `/sw.js` | `*/*` | 200, `content-type` starts with `text/javascript` or `application/javascript` |
| `/audiobookshelf/libarchive/wasm-gen/libarchive.wasm` | `*/*` | 200, `application/wasm` |
| `/audiobookshelf/assets/old.js` | `text/html` | 404 |
| `/audiobookshelf/api/nope` with a token; `/audiobookshelf/public/nope`; `/audiobookshelf/feed/nope/x` | `text/html` | same status and body as before this task |
| `/audiobookshelf/%2e%2e/outside.txt`, `/..%2foutside.txt`, `/.secret`, `/%E0%A4%A` | `*/*` | never the file; 404 |
| `POST /audiobookshelf/item/abc` | `text/html` | 404 page |
| `/audiobookshelf/sw.js` with the `ETag` it sent | `*/*` | 304 |

  Also: with `ROUTER_BASE_PATH=''` the same rules hold at the root; the `frame-ancestors 'self'` header is on `index.html` (and absent with `ALLOW_IFRAME=1`).
- [ ] **Step 2:** `cd server && bun test test/http/client.test.ts`. Expected: fails, module not found.
- [ ] **Step 3:** Implement `clientRoutes` and the config value.
- [ ] **Step 4:** The same command passes; then `gates.sh` and `contract.sh` pass with a built `client/dist` present and without one.
- [ ] **Step 5:** By hand: `bun --bun run --cwd client build`, start the server on a copy of the contract fixture, log in with a browser, reload on an item page. Commit `feat(server): serve the client build`.

### Task 2: The image

**Files:**
- Create: `Dockerfile`, `scripts/docker-smoke.sh`
- Modify: `.dockerignore` (deny by default: only `package.json`, `bun.lock`, `server/{package.json,src}`, `client` without `node_modules`, `dist`, `e2e`, and the `package.json` files the workspace needs)

**Interfaces:**
- Produces: `docker build -t <tag> .`; build argument `ROUTER_BASE_PATH` (default `/audiobookshelf`); `scripts/docker-smoke.sh <image> [linux/amd64|linux/arm64]`, exit 0 when all checks pass. Repo layout inside the image is `/app/server`, `/app/client/dist` (so `APP_ROOT` is `/app`).

Stages: client build on `$BUILDPLATFORM`; runtime dependencies for the target; `libnusqlite3` musl v1.2 per target, sha256 pinned, `curl --fail --retry 3`; Bun baseline for amd64 (`bun-v1.4.5/bun-linux-x64-musl-baseline.zip`, sha256 `96fb94108eed872ff623ed39007d6b5699a83a5d0086fcfba84921c18145e3e6`); runtime with `apk add --no-cache tzdata ffmpeg tini`.

Environment of the runtime stage: `PORT=80`, `NODE_ENV=production`, `CONFIG_PATH=/config`, `METADATA_PATH=/metadata`, `SOURCE=docker`, `NUSQLITE3_DIR=/usr/local/lib/nusqlite3`, `NUSQLITE3_PATH=/usr/local/lib/nusqlite3/libnusqlite3.so`, `FFMPEG_PATH=/usr/bin/ffmpeg`, `FFPROBE_PATH=/usr/bin/ffprobe`. `ENTRYPOINT ["tini", "--"]`, `CMD ["bun", "server/src/index.ts"]`, `EXPOSE 80`.

- [ ] **Step 1: Write `docker-smoke.sh`** (fails: no image). It creates its own temporary folders and an `abs-p5-smoke-*` container, and checks:
  - `/status` answers `serverVersion` `2.39.0` and `isInit` false; `POST /init` and login work;
  - `/` is the client, its first `assets/*.js` is JavaScript, `/audiobookshelf/api/nope` is not HTML with 200;
  - a library made over the contract fixture's media is scanned: item count, a duration from ffprobe, a cover resized to webp, a search for `ogretmen`-style input finds the accented title (nusqlite3 is loaded);
  - a WebSocket to `/audiobookshelf/socket.io/` answers `init`;
  - `docker stop` returns in under 10 s with exit code 0; a second start on the same volumes keeps user, library and item;
  - the image has no `legacy`, `*.test.ts`, `.env`, `.git`, `config` or `metadata` content, and no dev dependency (`typescript`, `vite`, `drizzle-kit`).
- [ ] **Step 2:** Write `Dockerfile` and `.dockerignore`; build for arm64 and run the smoke test. Expected: exit 0.
- [ ] **Step 3:** Build and run for amd64 under emulation; then once with `-e QEMU_CPU=Nehalem` (no AVX). Expected: `/status` answers in both. State in the report whether the emulator really hides AVX2 (run the non-baseline Bun the same way: it should fail).
- [ ] **Step 4:** Start the image on a copy of the local development data (`config/`, `metadata/` of the worktree): same row counts in every table before and after. Do not write any content of it into the report. Record the image size next to `ghcr.io/orhanveli/audiobookshelf:2.38.0`.
- [ ] **Step 5:** Commit `feat: Docker image for the Bun server and React client`.

### Task 3: CI builds and checks the image; publishing stays off

**Files:**
- Modify: `.github/workflows/modernize-ci.yml` (job `image`), `.github/workflows/ghcr-publish.yml`

- [ ] **Step 1:** Job `image`, matrix `ubuntu-24.04` (amd64) and `ubuntu-24.04-arm` (arm64), native builds, `docker-smoke.sh` on each, `permissions: contents: read`, no login and no push. Expected on GitHub: both green, each under 15 minutes.
- [ ] **Step 2:** `ghcr-publish.yml`: `paths` become `client/**`, `server/**`, `package.json`, `bun.lock`, `Dockerfile`, `.dockerignore` and the workflow; the smoke test runs on the amd64 image before the push step; tags stay `type=semver`, `X.Y`, `latest`, `edge`. Keep the repository guard. Do not run it: it only triggers on `master`, tags or by hand, and all three are the owner's.
- [ ] **Step 3:** Pin third-party actions by commit SHA in both files. Commit `ci: build and smoke-test the image on both architectures`.

### Task 4: The image under load

**Files:**
- Create: `contract/test/p5-image-stop.test.ts` (skipped unless `CONTRACT_NEXT_IMAGE` is set, the name Task 6 uses too)
- Modify: `server/porting/media-tools.md`, `server/porting/media.md`; code only where a check fails

- [ ] **Step 1:** `docker stop` during (a) a library scan of 300 generated files, (b) an episode download from a slow stub, (c) an m4b encode, (d) an open transcode stream. Each: exit code 0, under 10 s, originals byte-identical, no partial file that a scan would add, next start clean and the same job can run again.
- [ ] **Step 2:** `docker kill` (power loss) during (b) and (c): same expectations except the exit code.
- [ ] **Step 3:** With the image's ffmpeg: the `rtng` and series atoms of an m4b (#5670) are read back; a full disk (a small `tmpfs` as `/metadata`, then as the library) during embed and encode reports the disk-full error and keeps the original.
- [ ] **Step 4:** Restore of the 181 MB database: record the time in the container; the health check answers again afterwards.
- [ ] **Step 5:** Commit `test: stop, kill and full disk with the shipped image`.

### Task 5: Browser flows against the Bun server

**Files:**
- Modify: `client/scripts/parity/servers.ts`, `client/e2e/start-servers.ts`, `client/e2e/sw-replace.spec.ts`, `modernize-ci.yml` (`client-e2e`)

**Interfaces:**
- Produces: `startParityServers({ server: 'legacy' | 'next' })`; `E2E_SERVER` selects it, default `next`; with `next` the client comes from the Bun server on one origin, without Vite preview.

- [ ] **Step 1:** All ten smoke flows pass with `E2E_SERVER=next`. A failure is a parity bug: fix it in the server or client, with a contract case or unit test.
- [ ] **Step 2:** Add flows: login through a stub OIDC provider (whole redirect, not only the callback), backup create and restore, and a Turkish provider match (Storytel, D&R, Kitapyurdu through stubs).
- [ ] **Step 3:** `sw-replace.spec.ts`: legacy client and worker first, then the Bun server on the same origin (port). Expected: the new app after one reload, legacy caches gone.
- [ ] **Step 4:** Run the 12-area screenshot sweep once, legacy app on the legacy server against the new app on the Bun server. Expected: nothing beyond the known differences in `client/PORTING.md`. Report numbers only; captures are not committed.
- [ ] **Step 5:** Commit `test(client): smoke flows run against the Bun server`.

### Task 6: Parity sweep and rollback check with the image

**Files:**
- Modify: `contract/src/servers.ts`, `contract/README.md`, `modernize-ci.yml`
- Create: `contract/src/rollback.ts`, `contract/test/servers-image.test.ts`

**Interfaces:**
- Produces: `CONTRACT_NEXT_IMAGE` and `CONTRACT_LEGACY_IMAGE` (image names; unset means the source tree, as today). A container gets `--network host`, `--user <uid>:<gid>`, the harness's env, and the run's temp root mounted at the same path; it is removed on every exit path, a killed run included. `bun contract/src/rollback.ts` exits 0 when the rollback is safe.

- [ ] **Step 1:** Test: a container started by the harness answers `/healthcheck`, and is gone after `stop()` and after `SIGINT`.
- [ ] **Step 2:** The full contract and socket suite with `CONTRACT_NEXT_IMAGE`: all 2655 cases match. A difference caused only by another ffmpeg version is listed with its reason; any other is a bug to fix.
- [ ] **Step 3:** `contract/cases/pending/` and the deviation rows in `server/porting/*.md`: every recorded deviation still differs in the recorded way, and nothing else does. Write the list for the owner to `docs/superpowers/plans/2026-12-24-plan-5-deviations.md`, one line each in plain words.
- [ ] **Step 4:** `rollback.ts`: one new server on the fixture gets every mutating case (without those that delete a fixture library, item or user) and makes a backup; it stops. Then `ghcr.io/orhanveli/audiobookshelf:2.38.0` (a) opens that database, passes every read-only case against the new server on a second copy, and writes progress, a playlist and a setting; (b) restores the backup the new server made. Then the new image opens the database again. Expected: no lost row in a full table dump, `migrationsMeta` as the spec says.
- [ ] **Step 5:** CI: `contract` shards also run with the image on pushes to `feat/modernize-stack`, `rollback` as its own job. Commit `test(contract): run parity and rollback against the shipped image`.

### Task 7: Dependencies

**Files:**
- Modify: `package.json` (`overrides`), `server/package.json`, `client/package.json`, `contract/package.json`, `bun.lock`

- [ ] **Step 1:** For each of the 27 advisories of `bun audit` (16 high: `@xmldom/xmldom` through epubjs, `domutils` through htmlparser2, `ws` through socket.io): upgrade, or override inside the range the parent works with. Read the changelog of every major step first. `htmlparser2` is pinned at 8.0.1 for byte parity: its output must stay the same.
- [ ] **Step 2:** `bun audit` expected: 0 high. What stays gets a line in the report: is it in the image, can outside input reach it, why not fixed.
- [ ] **Step 3:** Tests that prove the replaced parts: an EPUB with odd XML opens in the reader (`xmldom`), feed parsing and HTML clean-up contract cases (`domutils`), socket suite (`ws`), a zip download (`minimatch` through archiver).
- [ ] **Step 4:** `gates.sh`, `contract.sh`, client tests, client build. Commit `chore(deps): fix known vulnerabilities`.

### Task 8: Documents for the switch

**Files:**
- Create: `docs/upgrade-to-2.39.md`, `docker-compose.yml` (example)
- Modify: `readme.md`, `docs/superpowers/plans/2026-12-16-plan-3-release-notes.md` (merged into the new file's notes)

- [ ] **Step 1:** `upgrade-to-2.39.md`, for a person who runs the container at home: what changes (release notes, schedules first), back up `/config` and `/metadata`, try the new image on a copy (exact commands), what to check, switch, go back to `2.38.0` (exact commands, and what is lost: nothing in the database, by Task 6).
- [ ] **Step 2:** The owner's test list in the same file: the 15 screens of `client/PORTING.md`, the mobile apps (login, streaming, progress, marking as unfinished #5844, offline sync, download queue, casting a transcoded stream), real OpenID login if used, schedules, one backup and restore on the copy.
- [ ] **Step 3:** `readme.md`: this fork's image and limits; remove links to upstream's demo, support and beta programmes that do not cover this fork; keep the credit and the licence. Follow every command once. Commit `docs: upgrade guide and test list`.

### Task 9: `legacy/` leaves the tree (branch `modernize/p5-cutover`, merged after the owner's test)

**Files:**
- Create: `scripts/fetch-legacy.sh`, `scripts/fetch-legacy.test.sh`
- Delete: `legacy/`, workflows that only serve upstream or legacy (`docker-build.yml`, `docker-build-v3.yml`, `notify-abs-windows.yml`, `close-issues-on-release.yml`, `component-tests.yml`, `integration-test.yml`, `unit-tests.yml`; look at `apply_comments.yaml`, `close_blank_issues.yaml`, `translate-credits.yml`, `lint-openapi.yml` and rule on each)
- Modify: `.gitignore`, `.github/actions/setup-contract/action.yml`, `modernize-ci.yml` (also on `master` and its pull requests; rename to `ci.yml`), `i18n-integration.yml` (`client/src/strings/`), `codeql.yml`, `CLAUDE.md`, `.worktreeinclude`

- [ ] **Step 1:** `fetch-legacy.sh` unpacks `v2.38.0` into `legacy/` with `git archive`, checks that the tag is commit `b7fc1d60de7e8b87bb6a47293bd4692374f891ac`, and never overwrites an existing `legacy/`. Its test covers: fresh, already there, tag missing (clear message with the `git fetch` command), wrong commit.
- [ ] **Step 2:** The OpenAPI files in `legacy/docs` and `custom-metadata-provider-specification.yaml` describe the API that stays: `git mv` them to `docs/api/`.
- [ ] **Step 3:** `git rm -r legacy`; every server, client, contract and Playwright job is green on GitHub with the fetched copy. `git grep -n 'legacy/'` hits only comments, the fetch script and test imports.
- [ ] **Step 4:** Commit `chore: remove the legacy app from the tree`. Do not merge.

## Final gate

1. Whole-branch review on the most capable model; all findings fixed; CI green.
2. The owner tests with `docs/upgrade-to-2.39.md` on a copy of their data. The image is built on their machine from the branch, or, only if they say so, pushed to GHCR as a test tag.
3. On the owner's word, each asked separately: merge `modernize/p5-cutover`, merge to `master` (publishes `edge`), tag `v2.39.0` (publishes `2.39.0`, `2.39` and `latest`).
