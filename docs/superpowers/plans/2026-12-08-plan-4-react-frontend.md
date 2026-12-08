# Plan 4: React Frontend Implementation Plan (index)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace `legacy/client` (Nuxt 2 / Vue 2) with a React 19 + Vite SPA in `client/` that has every legacy screen, the same URLs and the same look, talks to the unchanged HTTP API and Socket.IO protocol, and builds to `client/dist` for the Bun server to serve.

**Architecture:** Static SPA, client-side rendering only. TanStack Router (file routes mirroring `legacy/client/pages`) under a build-time base path; TanStack Query for everything fetched from the API; a few Zustand stores for browser-only state; one `fetch` wrapper with the legacy 401 → single-refresh queue; one socket provider whose global handlers write to the Query cache and the stores. Tasks 1–3 build the foundation, the shared UI kit and the app shell with a stub file for every cross-area component, so the screen areas then run in parallel without touching each other's files. Developed and verified against the **legacy** server (API unchanged), so it never waits for Plans 2–3.

**Tech Stack:** React 19, Vite 8, TypeScript (strict, workspace `typescript` 7), Tailwind CSS 4, shadcn/ui (CLI 4, Radix primitives), TanStack Query 5 / Router 1 / Virtual 3, Zustand 5, socket.io-client 4, Sonner, dnd-kit, hls.js, epubjs, react-pdf, libarchive.js, trix, date-fns, cron-parser, vite-plugin-pwa; Vitest 5 + Testing Library + MSW; Playwright for look-parity screenshots and smoke flows. Bun workspace.

**Spec:** `docs/superpowers/specs/2026-12-07-stack-modernization-design.md` (§4 frontend rows, §5.4 in full, §5.6 frontend bullets, §5.7, §8 items 6 and 10–12). Roadmap row 4: `docs/superpowers/plans/2026-12-07-modernization-roadmap.md`.

**Plan files** (this index plus one file per group of tasks; each task is self-contained with its Interfaces block):

| File | Tasks |
|---|---|
| `2026-12-08-plan-4-foundation.md` | 1 Foundation: scaffold, state mapping, theme, HTTP, socket, i18n, stores, tests |
| `2026-12-08-plan-4-ui-kit-and-shell.md` | 2 UI kit · 3 App shell, routes and stubs, login, parity tool, client CI |
| `2026-12-08-plan-4-library-and-items.md` | 4 Bookshelf + cards · 5 Item page · 6 Item edit modal · 7 Audiobook tools · 8 Collections, playlists, authors |
| `2026-12-08-plan-4-player-readers-podcasts.md` | 9 Player + Chromecast · 10 E-readers · 11 Podcasts |
| `2026-12-08-plan-4-admin-and-account.md` | 12 Config A (server, libraries, users, sessions, API keys) · 13 Config B (backups, auth, email, notifications, feeds, log, stats, metadata utils) · 14 Account, upload, batch, share |
| `2026-12-08-plan-4-finish.md` | 15 PWA, smoke flows, CI, full parity sweep, serving hand-off |

## Global Constraints

- **Owner rules.** Linux Docker is the only deploy target: no macOS-specific code; paths come from env/config. Never put credentials in URLs; tokens go in headers (or cookies the server sets), except where legacy API compatibility forces it, each exception listed in `client/PORTING.md`. HTTP API and socket protocol stay compatible with the mobile apps and legacy client: the client changes nothing on the wire. Every review finding gets fixed, Minors and Nits included. Owner-only: merging to `master`, force-push, tags, releases, GHCR visibility; workers push their sub-branch (`feat/modernize-stack/p4-<n>-<slug>`) with a plain `git push`. Workers avoid `rm` (each one waits for approval): use `git mv`, scratch dirs, and overwrite stubs instead of deleting them.
- **Legacy is the oracle.** Port behaviour from the legacy source (`legacy/client/**`); when this plan and legacy disagree, legacy wins and the task report says so. `legacy/` is read-only: no edits, no features. No new screens, flows, settings or API calls (spec §2, §5.4).
- **Dead code is not ported, and each drop is a ledger row** in `client/PORTING.md` (spec §5.4 "a screen is dropped only if it is unreachable"). Known dead: `cards/PodcastFeedSummaryCard`, `ui/QueryInput`, `modals/UploadImageModal`, `libraries/loadFolders`, `libraries` store `listeners`, `MediaPlayerContainer` `streamProgress/streamClosed/streamError` (compare against a non-existent `currentStreamId`), `stream_*` socket forwards that only reach those.
- **Legacy bugs a user can see are ported as is** and get a ledger row (example: `PlayerUi.increasePlaybackRate` precedence `a + b || 0.1`). A bug whose only effect is an uncaught exception in the console is fixed by not throwing, also with a ledger row.
- **Pinned versions** (checked with `npm view` on 2026-12-08; exact pins, no `^`): `react` / `react-dom` 19.3.1, `@types/react` 19.3.3, `vite` 8.4.2, `@vitejs/plugin-react` 6.3.1, `tailwindcss` / `@tailwindcss/vite` 4.3.5, `radix-ui` 1.8.4, `class-variance-authority` 0.7.1, `tailwind-merge` 3.7.3, `clsx` 2.1.1, `@tanstack/react-query` 5.108.7, `@tanstack/react-query-devtools` 5.108.7 (dev only), `@tanstack/react-router` 1.171.0, `@tanstack/router-plugin` 1.170.1, `@tanstack/react-virtual` 3.14.32, `zustand` 5.1.0, `socket.io-client` 4.8.4, `sonner` 2.0.8, `@dnd-kit/core` 6.3.1, `@dnd-kit/sortable` 10.0.0, `hls.js` 1.7.4, `epubjs` 0.3.93, `react-pdf` 11.1.0, `libarchive.js` 1.3.0, `date-fns` 4.4.0, `cron-parser` 5.10.7, `fast-average-color` 9.6.0, `trix` 2.1.20, `vite-plugin-pwa` 2.0.0; dev: `vitest` 5.1.2, `jsdom` 31.0.1, `@testing-library/react` 16.3.3, `@testing-library/user-event` 14.6.14, `@testing-library/jest-dom` 8.0.0, `msw` 3.0.10, `@playwright/test` 1.65.2, `pixelmatch` 8.0.0. shadcn CLI 4.24.1 runs through `bunx shadcn@4.24.1`, never as a dependency. `typescript` comes from the workspace (same as `server/`). Not installed: `lucide-react` (icons are the legacy Material Symbols and absicons fonts), `axios`, any i18n library, any Vue package.
  - `trix` 2.1.20, not legacy's 1.3.1: every 1.x release has open XSS advisories (`npm audit`: 7 moderate on 1.3.5). Task 2 proves the stored HTML is unchanged for the legacy inputs; if it is not, stop and ask the owner.
  - `libarchive.js` 1.3.0 matches the `worker-bundle.js` and `wasm-gen/libarchive.wasm` files legacy ships; the legacy server also loads that wasm from the client dist (`legacy/server/libs/libarchive/wasm-module.js:225`), so the file stays at `client/dist/libarchive/wasm-gen/libarchive.wasm`.
- **Base path.** `ROUTER_BASE_PATH` is read at **build time** (default `/audiobookshelf`), normalised exactly like `server/src/config.ts` `normalizeBasePath` (trim, leading `/`, no trailing `/`, `''` and `/` → `''`). It sets Vite `base` (`<path>/`) and the router `basepath`. Every asset and API URL is built with it; no hard-coded `/Logo.png` or `/libarchive/...` (legacy relied on the server's unprefixed-URL rewrite).
- **Same URLs.** Route paths, params and query strings are legacy's (spec §5.4), so bookmarks and deep links keep working. Optional params stay optional (`/library/:library/bookshelf/:id?`, `/library/:library/series/:id?`).
- **Same look.** Bar: "a user switching between the two sees the same app": layout, spacing, colours, typography, icons and states (hover, empty, loading, error) at desktop 1440×900 and mobile 390×844. Pixel identity is not required. Legacy Tailwind class strings are ported verbatim wherever a legacy element maps to a plain element.
- **Browser state is compatible.** localStorage keys and JSON shapes are unchanged, so a browser switching from the legacy client keeps its login and settings: `token`, `userSettings`, `lang`, `volume`, `playerQueueAutoPlay`, `absDeviceId`, `ereaderSettings`, `ebookLocations-<itemId>`, `versionData`, `lastVerCheck`, `ignoreVersion`.
- **i18n.** `client/src/strings/*.json` are byte-for-byte copies of `legacy/client/strings/*.json`. User-visible text comes from `useStrings()` / `getString()` (Task 1) except where legacy hard-codes it.
- **Chromecast receiver ID** `FD1F76C5`. Client version string `2.39.0` (`client/package.json`, same as the server).
- **Code style.** Root `.prettierrc` (no semicolons, single quotes, `printWidth` 400). Components live at `client/src/components/<legacy dir>/<LegacyName>.tsx` (e.g. `components/cards/LazyBookCard.tsx`) so a reviewer can put the two files side by side. Tests sit next to the file: `<Name>.test.tsx`. No `any` in `src/` outside `test/`; API payload types live in `client/src/api/types/*.ts`.
- **Conventional commits**, scope `client`: `feat(client): …`, `test(client): …`.

## Review Focus

- **Access token expires while several requests are in flight** (a bookshelf scroll fires many page loads at once): exactly one `POST /auth/refresh`, every queued request retried once with the new token, the socket re-sends `auth`; a failed refresh clears `token` and lands on `/login` once. Pinned in Task 1 (`http.test.ts`) and Task 3 (socket re-auth test).
- **Hard reload on a deep link** (`/audiobookshelf/item/<id>`, `/audiobookshelf/library/<id>/bookshelf/series?filter=…`) while logged in: bounce through `/login?redirect=<encoded path+query>` and land back on the same URL; `/` and `/batch` bounce without `redirect` like legacy. Also with a build made with `ROUTER_BASE_PATH=''`. Pinned in Task 3 (`guards.test.tsx`) and Task 15 (smoke).
- **OIDC callback `?accessToken=…`**: the token is stored and removed from the address bar and history (`history.replaceState`) before anything else runs; `?error=` is shown as a toast and stripped. Pinned in Task 3 (`login.test.tsx`).
- **Large library** (≥ 2,000 items) with window resize and cover-size changes: page size is recomputed from the measured card like legacy, no page is requested twice, scroll position is restored on Back. Pinned in Task 4 (`useBookshelfLayout.test.ts`, large-library parity run).
- **Language with missing keys and placeholders**: missing keys fall back to `en-us`, `{0}`-style placeholders without a value stay literal, the date-fns locale and `<html lang>` switch, and the visible page re-renders without a reload. Pinned in Task 1 (`i18n.test.ts`).

---

## Task graph and parallel groups

| Wave | Tasks | Runs | Merge before |
|---|---|---|---|
| A | 1 → 2 → 3 | one worker, sequential | everything else |
| B | 4, 5, 6, 7, 9, 10, 11, 12, 13 | parallel, 3–5 Herdr workers at a time (start with 4, 9, 12; then 5, 6, 11; then 7, 10, 13) | — |
| C | 8 (needs 4: `AuthorCard`, `ItemSlider`), 14 (needs 6: `BookDetailsEdit`/`PodcastDetailsEdit`; needs 9: `PlayerUi`) | parallel | 15 |
| D | 15 | one worker | Plan 5 |

Why it parallelises: Task 3 creates every route file and a typed stub for every component imported across areas (the global modals, `BookmarksModal`, `EpisodeFeedModal`, `MediaPlayerContainer`, `Reader`). An area task only overwrites its own stubs and creates files under its own paths, so wave-B branches do not conflict. Shared files (`api/keys.ts`, `stores/*`, `components/ui/*`) are frozen after Task 3: an area that needs a change there says so in its report, and the coordinator applies it on `feat/modernize-stack` between merges.

Each wave-B/C task branches from the latest `feat/modernize-stack`, rebases before review, and is merged by the coordinator after review. CI (Task 3 adds the client job) must be green on the sub-branch.

## Area task template (Tasks 4–14)

Every area task has Files, Interfaces, Tests and Parity routes, and runs these steps (the task lists only what differs):

1. **Read legacy** for every file in the task's "Legacy" list (pages, components, store fields they touch). Note every API call, socket event, store field and `$eventBus` event; map each to Task 1's Interfaces (`client/STATE-MAPPING.md` says where each one went).
2. **Write the failing tests** the task lists (Vitest + Testing Library + MSW, behaviour not markup). Each legacy Cypress assertion named in the task becomes a test.
3. **Run** `bun run --cwd client test <paths>` → FAIL.
4. **Implement**: overwrite the stubs the task owns, add its components and API hooks. Query keys come from `qk` (Task 1); new keys go in `client/src/api/<area>.ts` under the area's own root (`['podcasts', …]`).
5. **Run** `bun run --cwd client test`, `bunx tsc --noEmit -p client`, `bunx prettier --check client/src` → PASS / clean.
6. **Parity**: add `client/scripts/parity/routes/<area>.ts` (routes, actors, `prepare` steps that open each modal and menu state), run `bun client/scripts/parity/run.ts --area <area>`, fix differences until the report meets the look bar, then copy the report's side-by-side PNGs for every route into the task report (path under `.superpowers/sdd/plan-4/`, gitignored).
7. **Ledger**: add `client/PORTING.md` rows for every dropped dead file, ported legacy bug, or credential-in-URL exception.
8. **Commit and push** the sub-branch.

## Look parity: how it is checked

- **Tool** (Task 3): `client/scripts/parity/run.ts`. It starts the legacy server on a temp copy of the contract fixture with `startServers({ only: 'legacy' })` from `contract/src/servers.ts`, so the legacy server serves the legacy client (`legacy/client/dist`, built once with `cd legacy/client && npm ci && npm run generate`). It builds the new client with `ROUTER_BASE_PATH=/audiobookshelf` and serves it with `vite preview`, proxying the API paths to the same legacy server. Both apps therefore show the same data from one server at the same moment.
- For each route spec it logs both apps in as the route's actor (fixture users from `contract/fixtures/users.ts`), opens the path, runs `prepare(page, app)`, waits for network idle and `document.fonts.ready`, hides toasts and disables animations with injected CSS, and screenshots at desktop 1440×900 and mobile 390×844. Output: `client/.parity/<area>/<route>-<viewport>.{legacy,new,diff}.png` and `client/.parity/<area>/report.html` (side by side, pixelmatch diff percentage as a hint only). `client/.parity/` is gitignored.
- **Data:** the contract fixture (5 users, 2 libraries, 3 books, 1 podcast with 2 episodes, collection, playlist, progress, share, RSS feed). Task 4 adds `client/scripts/parity/large-library.ts` (generates ≥ 2,000 tiny books and scans them into the legacy server) for the bookshelf performance check.
- **Who:** the area worker runs it and attaches the images; the task reviewer judges them against the bar in Global Constraints and lists every visible difference as a finding; Task 15 re-runs every area on the merged branch; the owner spot-checks at cutover (spec §5.4).

## Dev workflow (during Plan 4)

- Legacy server with fixture data: `bun client/scripts/dev-legacy.ts` (Task 3) starts legacy via `startServers({ only: 'legacy' })` and prints its origin and the fixture logins. Or run legacy on your own data: `cd legacy && npm run dev` (port 3333).
- New client: `ABS_SERVER_URL=<legacy origin> bun run --cwd client dev` (Vite on port 3000; default target `http://localhost:3333`). The Vite dev and preview servers proxy legacy's list, `${base}/{api/,public/,hls/,auth/,feed/,status,login,logout,init}`, plus `${base}/socket.io` with `ws: true` (legacy dev connected the socket straight to :3333; through the proxy it stays same-origin).
- Against the new server once its areas land (Plan 2): the same `ABS_SERVER_URL` pointing at `bun server/src/index.ts`.

## Serving `client/dist` (hand-off to Plans 2 and 5)

- **Today:** the legacy server serves Nuxt's `legacy/client/dist` with `express.static` under the base path, plus 21 dynamic routes that return `index.html` (`legacy/server/Server.js:396-426`); every other page works because `nuxt generate` wrote `<route>/index.html`. There is no catch-all and no special `sw.js` route.
- **`client/dist` after Plan 4:** one `index.html`, hashed bundles in `assets/`, and the public files at the root (`favicon.ico`, `icon.svg`, `icon192.png`, `icon48.png`, `icon64.png`, `ios_icon.png`, `Logo.png`, `book_placeholder.jpg`, `textures/`, `fonts/`, `libarchive/`, `robots.txt`, `sw.js`, `manifest.webmanifest`).
- **What the Bun server must do (Plan 5; the Plan 2 index leaves client serving out on purpose):** under `${ROUTER_BASE_PATH}/`, after the API, `/hls`, `/public`, `/feed`, auth, `/init`, `/status`, `/ping`, `/healthcheck` routes: serve files from `client/dist` with Plan 2's static/Range helper (conditional GET, no extra cache headers: legacy sends `express.static` defaults), then answer every other `GET`/`HEAD` that accepts `text/html` with `client/dist/index.html`. Unprefixed URLs keep legacy's rewrite. `client/dist/libarchive/wasm-gen/libarchive.wasm` stays where the server-side libarchive port expects it. Record the SPA fallback (any unknown page now gets the app instead of Express's 404 page) as a deviation row in `server/PORTING.md`.
- **Plan 5:** the Docker client stage runs `bun install --frozen-lockfile` and `ROUTER_BASE_PATH=$ROUTER_BASE_PATH bun --bun run --cwd client build` (no Node in the Bun image; Task 1 proves the build works under `bun --bun`). At cutover: delete `legacy/client` with the rest of `legacy/`; `.github/workflows/i18n-integration.yml` and `component-tests.yml` point at `legacy/client` and must move to `client/src/strings` and Vitest or be removed; the owner runs the Chromecast check (spec §5.4).

## Owner decisions (were open questions)

Answered by the owner on 2026-12-08: keep the advplyr update URL, Vite 8's default browser target, trix 2 (the plan defaults).

1. **Update check source.** Legacy checks `https://api.github.com/repos/advplyr/audiobookshelf/releases` and compares with its own version. With this fork at 2.39.0, users would see upstream releases as updates. Plan default: keep legacy's URL (parity); say if it should point at `orhanveli/audiobookshelf` instead.
2. **Oldest browser.** Spec default is Vite 8's default target (current evergreen, current iOS Safari). Name a device if an older one must keep working.
