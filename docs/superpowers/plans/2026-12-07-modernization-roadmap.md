# Stack Modernization — Plan Roadmap

**Spec:** `docs/superpowers/specs/2026-12-07-stack-modernization-design.md`

The spec spans several subsystems, so it is delivered as a sequence of plans. Each plan produces working, tested software on its own. Later plans are written when their predecessor lands, because they build on its interfaces (they are not pre-written so they don't drift).

| # | Plan | Branch | Depends on | Parallel workers | Status |
|---|---|---|---|---|---|
| 0 | GHCR publishing + legacy `2.38.0` rollback image | `chore/ghcr-publish` → `master` | — | 1 | written |
| 1 | Backend foundation: layout move, Bun workspace, config, SQLite/Drizzle, contract harness + fixtures, HTTP skeleton, auth, first endpoints, porting guide, CI | `feat/modernize-stack` | — | 1 (sequential) | done (2026-12-08, head 08e0e4ce) |
| 2 | Backend API areas: every remaining `/api`, `/hls`, `/public`, `/feed`, OIDC route ported to contract parity; shared SSRF-safe `fetch` wrapper and the static/media Range helper come first | sub-branches of `feat/modernize-stack` | 1 | one worker per area (≈6–8) | after 1 |
| 3 | Realtime + background: Socket.IO service, scanner, watcher, cron, tasks, podcasts, backups, ffmpeg, email/notifications | sub-branches | 1 (parts of 2) | 3–4 | after 1 |
| 4 | Frontend: React rewrite of `legacy/client` (Vite SPA, shadcn/ui, TanStack Query/Router, Zustand; same look) | sub-branches | 1 (runs against legacy server; API unchanged) | 3–5 | after 1, parallel with 2–3 |
| 5 | Docker image, full parity sweep, rollback check, cutover | `feat/modernize-stack` → `master` | 2, 3, 4 | 1 | last. At cutover re-check `.github/workflows/ghcr-publish.yml`: its `paths` filter and build context still use the pre-move layout (`client/**`, `server/**`, `index.js`, `tsconfig.server.json`, `Dockerfile`) |

**Gates between plans:** contract suite green for everything ported so far; `bun test` green; no macOS-specific code (`grep` gate from Plan 1 Task 10).

**Owner-only steps** (never done by agents without asking): pushing tags, publishing releases, changing GHCR package visibility, merging to `master`, the mobile-app test pass before cutover.

## Carried from Plan 1

Most carries are rows in `server/PORTING.md` (pending contract cases, OIDC, logging sinks, path case). These are not:

- **Plan 2 planning:** contract CI time grows with mutating cases (two server starts each). Before the case count doubles, group cases that can share a fresh server pair, or split areas into a job matrix (20-minute job timeout).
- **Plan 2 settings/auth area:** the "local auth disabled" login behaviour is unit-tested only; per-case `env`/`setup` (contract README) now lets it become a contract case.
- **Plan 5 or a separate fix:** the Cypress "Component Tests" job fails with `* is not a valid URL` on `master` too (run 47887273166 on b7fc1d60); expect a red check on branch PRs until fixed.

## Carried from Plan 4

The React client (`client/`) is done and checked against the legacy server; these are for Plan 5 and cutover:

- **Bun server serves `client/dist`** (Plan 5): what it must do is in the Plan 4 index, section "Serving `client/dist`" (`2026-12-08-plan-4-react-frontend.md`): static files under `${ROUTER_BASE_PATH}/` after the API and server routes, then `index.html` for every other `GET`/`HEAD` that accepts HTML, with the SPA fallback recorded as a deviation in `server/PORTING.md`. `sw.js` (service worker, scope `${ROUTER_BASE_PATH}/`) and `manifest.webmanifest` are plain files at the dist root; `.js`/`.mjs` must be served as `text/javascript` (a worker or module with another type is refused).
- **Docker client stage** (Plan 5): `bun install --frozen-lockfile`, then `ROUTER_BASE_PATH=$ROUTER_BASE_PATH bun --bun run --cwd client build` (no Node in the Bun image).
- **Workflows still on `legacy/client`** (cutover): `.github/workflows/component-tests.yml` (Cypress) and `i18n-integration.yml` must move to `client/src/strings` and Vitest, or go. The Cypress assertions are already carried by Vitest (`client/PORTING.md`, "Coverage audits"). `modernize-ci.yml` `client-e2e` builds `legacy/client`: the smoke flows run against the legacy server and `e2e/sw-replace.spec.ts` replays the legacy service worker, so once `legacy/` is deleted point the smoke flows at the Bun server and keep or retire the swap check.
- **Owner checks at cutover:** the spot-check list at the top of the Plan 4 final parity report (`.superpowers/sdd/2026-12-08-plan-4-react-frontend/final-parity/`). The Chromecast real-device check was dropped by the owner (2026-12-09); Cast is tested with fakes only.
- **Not done in Plan 4, for Plan 5 (server side):** sanitizing HTML in episode `PATCH` bodies and in scanned tags. The client renders descriptions and show notes as legacy did.
- **Open owner questions:** none. The three from 2026-12-08 (update URL, oldest browser, trix 2) were answered.
