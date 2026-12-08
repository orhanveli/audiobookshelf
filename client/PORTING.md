# Porting the legacy client

How `legacy/client` (Nuxt 2 / Vue 2) maps to `client/` (React 19, Vite, TanStack Query/Router, Zustand). State destinations are in `STATE-MAPPING.md`. Legacy is the oracle: when this file and legacy disagree, legacy wins.

## Conventions

- **File mirroring.** A legacy component `components/<dir>/<Name>.vue` becomes `src/components/<dir>/<Name>.tsx`; a page `pages/<path>.vue` becomes the route file under `src/routes/` with the same URL. Tests sit next to the file as `<Name>.test.tsx`.
- **Props.** `v-model` on inputs → `value` + `onChange(value)`; on modals → `open` + `onOpenChange(open)`. `.sync` props → `x` + `onXChange`. `$refs` method calls → `forwardRef` + `useImperativeHandle`, only where the parent calls methods. `Vue.extend` mounting (hand-made bookshelf cards) → plain components under TanStack Virtual. `v-click-outside` → Radix outside-click or `useClickOutside`.
- **`$toast`** → `lib/toast.ts` (Task 2). **`$strings`** → `useStrings()`; outside React `getString()`. **`$axios`** → `api` / `apiFetch` from `lib/http.ts` (the only way to call the server). **`$root.socket.on`** → `useSocketEvent`. **`$eventBus`** commands → `lib/bus.ts`; everything else → a store or the Query cache.
- **Query keys per area.** Shared keys are in `api/keys.ts` (`qk`); an area adds keys under its own root in its own `api/<area>.ts`, and payload types in `api/types/<area>.ts` (no `any` outside `test/`). Items are written with a prefix write: `queryClient.setQueriesData({ queryKey: ['items', id] }, item)`.
- **Frozen shared files.** After Task 3, every file Tasks 1–3 created or modified is frozen: `client/package.json`, `bun.lock`, `api/keys.ts`, the Task 1 `api/types/*`, `api/libraries.ts`, `stores/*`, the Task 1–3 `lib/*`, `components/ui/*`, `routes/__root.tsx`, `routes/_authed.tsx`, `routes/_authed/library/$library/route.tsx`, `routeTree.gen.ts`, `scripts/parity/*` (except `routes/<area>.ts`). An area that needs a change there says so in its report; the coordinator applies it. New files are not frozen. This file is frozen except that each task appends rows under its own Ledger heading.
- **Strings, base path, browser state.** `src/strings/*.json` are byte-for-byte copies of legacy's; never edit them. Every asset and API URL goes through `routerBasePath` (`apiUrl()`, `covers.ts`, Vite `base`). localStorage keys and JSON shapes stay legacy's (`token`, `userSettings`, `lang`, `volume`, `playerQueueAutoPlay`, `absDeviceId`, `ereaderSettings`, `ebookLocations-<itemId>`, `versionData`, `lastVerCheck`, `ignoreVersion`).

## Dev workflow

- Legacy server: `bun client/scripts/dev-legacy.ts` (Task 3; fixture data, prints origin and logins) or `cd legacy && npm run dev` (port 3333). New client: `ABS_SERVER_URL=<legacy origin> bun run --cwd client dev` (Vite on port 3000; default target `http://localhost:3333`); once Plan 2 areas land, point `ABS_SERVER_URL` at `bun server/src/index.ts`.
- The Vite dev and preview servers proxy only the legacy server paths, with anchored RegExp keys (`^${base}/(api|public|hls|auth|feed)/`, `^${base}/(status|logout|init)(\?|$)`, `^${base}/login(\?|$)` with a bypass that leaves `GET` to the SPA, `^${base}/socket\.io/` with `ws: true`). A plain prefix key such as `${base}/login` would send the app's own login page to legacy. Gates: `bun run --cwd client test`, `bun run --cwd client typecheck`, `bunx prettier --check client/src client/*.ts`, `ROUTER_BASE_PATH=/abs bun --bun run --cwd client build`.

## Ledger (deviations, dropped dead code, legacy bugs kept; each task appends only under its own heading)

### Tasks 1–3

| Where                                                                                                                          | Legacy                                                                                                                        | Here                                                                                      | Why                                        |
| ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------ |
| `lib/http.ts` token refresh                                                                                                    | `plugins/axios.js:43,71` marks only the first 401 request `_retry`; queued retries that 401 again could start another refresh | Every request retries once; a retried 401 rejects without a second refresh                | Not user-visible; stops a refresh loop     |
| `lib/http.ts` refresh without a token in the answer                                                                            | `plugins/axios.js` rejects the first request and leaves queued requests waiting forever                                       | Treated as a failed refresh: every waiter rejects, session cleared, `onAuthFailure`       | Not user-visible; no hung requests         |
| `lib/format.ts` `secondsToTimestamp(s, includeMs)`                                                                             | Milliseconds computed from the remaining seconds minus the whole input: wrong past one minute (`3661.25` → `1:01:01.750`)     | Ported as is                                                                              | User-visible legacy bug                    |
| `lib/i18n.ts` Norwegian (`no`)                                                                                                 | Asks date-fns for locale `no`, which does not exist (`nb` does), so dates keep the previous locale                            | Ported as is                                                                              | User-visible legacy bug                    |
| `lib/version-check.ts` cache                                                                                                   | Compares `versionData.version`, a field it never stores, so it re-checks GitHub on every call once data is saved              | Ported as is                                                                              | Request parity                             |
| `lib/sanitize.ts`                                                                                                              | `Buffer.byteLength(_, 'utf16le')` and `path.extname`                                                                          | Same counting (2 bytes per UTF-16 unit) and a port of Node's posix `extname`; no `Buffer` | Browser has no `Buffer`; results identical |
| `lib/random-id.ts`                                                                                                             | `nanoid`                                                                                                                      | Same alphabet and default length on `crypto.getRandomValues`                              | Not a dependency                           |
| `stores/ui.previousPath`, `stores/player.setQueueItems`                                                                        | `setPreviousPath`, `setPlayerQueueItems` are never committed                                                                  | Kept                                                                                      | Task 1 interface names them                |
| `libraries` `loadFolders`, `listeners`; `globals.setSelectedAuthor`; `scanners.checkPodcastProviderExists`; `tasks.removeTask` | Never called                                                                                                                  | Dropped: dead                                                                             |                                            |
| `styles/app.css` toast offsets                                                                                                 | `.app-bar*` / `.no-bars` padding on vue-toastification containers                                                             | Dropped here; Sonner offsets in Task 2                                                    | Different toast library                    |

### Task 4

| Where | Legacy | Here | Why |
| ----- | ------ | ---- | --- |

### Task 5

| Where | Legacy | Here | Why |
| ----- | ------ | ---- | --- |

### Task 6

| Where | Legacy | Here | Why |
| ----- | ------ | ---- | --- |

### Task 7

| Where | Legacy | Here | Why |
| ----- | ------ | ---- | --- |

### Task 8

| Where | Legacy | Here | Why |
| ----- | ------ | ---- | --- |

### Task 9

| Where | Legacy | Here | Why |
| ----- | ------ | ---- | --- |

### Task 10

| Where | Legacy | Here | Why |
| ----- | ------ | ---- | --- |

### Task 11

| Where | Legacy | Here | Why |
| ----- | ------ | ---- | --- |

### Task 12

| Where | Legacy | Here | Why |
| ----- | ------ | ---- | --- |

### Task 13

| Where | Legacy | Here | Why |
| ----- | ------ | ---- | --- |

### Task 14

| Where | Legacy | Here | Why |
| ----- | ------ | ---- | --- |

### Task 15

| Where | Legacy | Here | Why |
| ----- | ------ | ---- | --- |

## Credential-in-URL exceptions (tokens otherwise go in headers or server-set cookies)

| Where                                  | Credential   | Why                                             | Mitigation                                                                                                        |
| -------------------------------------- | ------------ | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| OIDC callback (`/login?accessToken=…`) | Access token | The legacy server's OIDC redirect puts it there | Stored, then removed from the address bar and history (`history.replaceState`) before anything else runs (Task 3) |
