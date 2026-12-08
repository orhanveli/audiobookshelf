# Plan 4 — Finish (Task 15)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

Index, Global Constraints and Review Focus: `docs/superpowers/plans/2026-12-08-plan-4-react-frontend.md`. Wave D: starts after Tasks 1–14 are merged into `feat/modernize-stack`. One worker.

---

### Task 15: PWA replacement, smoke flows, CI, full parity sweep, hand-off

**Files:**
- Create: `client/src/sw.ts`, `client/e2e/{servers.ts,smoke.spec.ts,sw-replace.spec.ts}`, `client/playwright.config.ts`, `client/scripts/sw-swap-server.ts`
- Modify: `client/vite.config.ts` (PWA plugin), `client/src/main.tsx` (registration), `.github/workflows/modernize-ci.yml` (new `client-e2e` job), `client/PORTING.md` (Cypress mapping, final ledger), `docs/superpowers/plans/2026-12-07-modernization-roadmap.md` ("Carried from Plan 4" section)

**Interfaces:**
- Consumes: every earlier task; `client/scripts/parity/*` server start-up (Task 3) is reused by `e2e/servers.ts` (`startE2eServers(): Promise<{ legacyOrigin: string; clientOrigin: string; stop(): Promise<void> }>`).
- Produces: `client/dist/sw.js` and `client/dist/manifest.webmanifest`; the `client-e2e` CI job.

- [ ] **Step 1: Record the legacy service worker.** Build the legacy client (`cd legacy/client && npm ci && npm run generate`), serve it with the legacy server, and record from Chromium: the registered script URL, its scope, and `caches.keys()`. Expected from `@nuxtjs/pwa` 3: `${base}/sw.js`, scope `${base}/`, no precache (workbox `offline: false`, `cacheAssets: false`). Write the observed values into `client/PORTING.md`; if they differ, the new worker uses the observed URL and scope.
- [ ] **Step 2: Write the failing test** `e2e/sw-replace.spec.ts`: `sw-swap-server.ts` serves `legacy/client/dist` under `/audiobookshelf/` (navigations → its `index.html`); the test loads it, waits for `navigator.serviceWorker.controller` with the legacy script URL, then tells the server to switch to `client/dist` on the same origin, reloads **once**, and asserts: the React root is rendered, `navigator.serviceWorker.controller.scriptURL` ends with `/audiobookshelf/sw.js` and the active worker is the new one (it answers a `postMessage({ type: 'version' })` with `'2.39.0'`), and `caches.keys()` is empty.
- [ ] **Step 3: Run** `bunx playwright test e2e/sw-replace.spec.ts` → FAIL.
- [ ] **Step 4: Implement.** `vite-plugin-pwa` with `strategies: 'injectManifest'`, `srcDir: 'src'`, `filename: 'sw.ts'` (emitted as `sw.js`), `injectManifest: { injectionPoint: undefined }` (no precache: legacy cached nothing), `scope` = base path + `/`, `injectRegister: 'script'`, manifest = legacy's (`name`/`short_name` `Audiobookshelf`, `display: standalone`, `background_color` and `theme_color` `#232323`, icons `icon.svg` `sizes: any` and `icon192.png` `sizes: any` under the base path); `index.html` keeps legacy's PWA meta (`apple-mobile-web-app-status-bar-style: black`, `apple-mobile-web-app-capable`, `theme-color`). `sw.ts`: `install` → `skipWaiting()`; `activate` → `clients.claim()` and delete every cache; answers the `version` message; no `fetch` handler.
- [ ] **Step 5: Run** → PASS. Commit `feat(client): service worker that replaces the legacy one`.
- [ ] **Step 6: Write the smoke flows** `e2e/smoke.spec.ts` (legacy server on the contract fixture, new client from `vite preview`, Chromium, desktop viewport). Each is one `test`:
  - Login as `user` and logout; reload on `/item/<id>` deep link bounces through `/login?redirect=…` and returns (Review Focus 2).
  - Browse: home shelves render, open the book library's bookshelf, open an item.
  - Play with progress sync: play a fixture book, wait 25 s, assert a `POST …/api/session/<id>/sync` with `timeListened ≥ 20` and that `GET /api/me/progress/<itemId>` shows `currentTime > 0`; add a bookmark; close the player (`/close` sent).
  - Upload: as `root`, upload one fixture mp3 into the book library; after the scan the new item appears.
  - Edit metadata incl. match: change the title in the edit modal and save; Match tab with `page.route` returning a fixed `/api/search/books` result → apply → title updated (covers the Storytel/D&R/Kitapyurdu custom-provider flow on the client side; real providers are exercised by the server contract suite).
  - Podcast add and download: `page.route` returns a fixed `/api/podcasts/feed` response → new-podcast modal → podcast created; in its episode feed modal select one episode → the client sends `POST /api/podcasts/<id>/download-episodes` with it (the server's real download needs internet: Plan 3's and the owner's check).
  - Settings: toggle one server setting and see it persisted after reload.
  - OIDC callback: obtain a token with `POST /login`, open `/login?accessToken=<token>`; lands logged in and `location.search` has no `accessToken` (Review Focus 3).
  - Language: switch to `de` on the account page; labels change without reload; reload keeps `de`.
  - E-reader: open the fixture epub, turn a page, `PATCH /api/me/progress/<id>` carries an `epubcfi` location.
- [ ] **Step 7: Run** `bunx playwright test` → all PASS (fix the app, not the tests, when a flow fails; legacy behaviour decides).
- [ ] **Step 8: CI.** Add job `client-e2e` to `modernize-ci.yml` (`ubuntu-24.04`, `timeout-minutes: 20`, needs `test`): Bun + Node 24 setup as in the existing job, ffmpeg, `bun install --frozen-lockfile`, `cd legacy && npm ci && npm run build:server`, `cd legacy/client && npm ci && npm run generate`, `bunx playwright install --with-deps chromium`, `bun --bun run --cwd client build`, `bunx playwright test -c client/playwright.config.ts`; upload the Playwright report as an artifact on failure. Lint with actionlint → clean. Push and verify `gh run list --workflow modernize-ci.yml --branch <sub-branch> --limit 1` → `success`.
- [ ] **Step 9: Full parity sweep.** On the merged branch run `bun client/scripts/parity/run.ts` for every area (`shell`, `bookshelf`, `item`, `item-edit`, `audiobook-tools`, `collections`, `player`, `reader`, `podcasts`, `config-a`, `config-b`, `account`) and the large-library check from Task 4. Collect the side-by-side images into one report (`.superpowers/sdd/plan-4/final-parity/`); the reviewer checks every route against the look bar; every difference is fixed in this task. Write the owner's spot-check list (10–15 screens, both widths, plus the Chromecast steps from Task 9) at the top of the report.
- [ ] **Step 10: Coverage audits** in `client/PORTING.md`: (a) a table mapping every assertion of every legacy Cypress spec (`cypress/tests/**`) to the Vitest test that carries it; (b) every route in `legacy/client/pages` → its route file and page; (c) every modal from the Task-3 inventory → its component; (d) the ledger complete (dead code, ported bugs, credential-in-URL exceptions). Any gap found is fixed here.
- [ ] **Step 11: Hand-off.** Add "Carried from Plan 4" to the roadmap: the Bun server's client serving (index "Serving `client/dist`"), the Docker client build command, the workflows that still point at `legacy/client` (`component-tests.yml`, `i18n-integration.yml`), the owner's spot-check and Chromecast checks at cutover, and any open owner question still unanswered.
- [ ] **Step 12: Verify** `bun run --cwd client test`, `bunx tsc --noEmit -p client`, `bunx prettier --check client`, `scripts/check-no-macos.sh`, `bunx playwright test -c client/playwright.config.ts` → all PASS. Commit `test(client): smoke flows, parity sweep and plan 4 hand-off`; push; CI green.
