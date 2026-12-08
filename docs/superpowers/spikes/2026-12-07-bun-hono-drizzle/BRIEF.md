# Spike: Hono + Drizzle (bun:sqlite) + Socket.IO on Bun — THROWAWAY

You are a worker. A coordinator agent will read your report. Work only in this worktree:
`/Users/orhanveli/projects/others/open-source/audiobookshelf-modernize` (branch `feat/modernize-stack`).

## Goal
Prove or disprove that the Audiobookshelf backend (today: Express 4 + Passport + Sequelize/sqlite3 + Socket.IO on Node) can move to
**Bun 1.4 + Hono + Drizzle ORM on `bun:sqlite` + Socket.IO via `@socket.io/bun-engine`**, keeping the HTTP API and socket protocol byte-compatible.
This is a spike: minimal code, no polish, no production tests. Answer the questions below with evidence.

## Rules
- All code in a new `spike/` folder at the worktree root, with its own `package.json` (use `bun add`). Do NOT modify existing `server/` or `client/` code.
- Do NOT touch the real DB. Copy `/Users/orhanveli/projects/others/open-source/audiobookshelf/config/absdatabase.sqlite` into `spike/data/` and use the copy. Add `spike/data/` to a `spike/.gitignore`.
- Do NOT commit. Do NOT push.
- Look up current docs (Context7 / official READMEs) for Hono, Drizzle (bun-sqlite driver + `drizzle-kit pull`), `@socket.io/bun-engine`, `bun:sqlite`. Don't guess APIs.
- TypeScript, strict.

## Checks (each: PASS / FAIL / PARTIAL + evidence: command run, output excerpt)
1. **Drizzle introspection**: run `drizzle-kit pull` (sqlite dialect) against the DB copy. Does it generate a usable schema for all tables? Note anything it got wrong (JSON columns, dates, UUID PKs, indexes, FKs).
2. **bun:sqlite + nusqlite3 extension**: load `/Users/orhanveli/projects/others/open-source/audiobookshelf/libnusqlite3.dylib`. On macOS this needs `Database.setCustomSQLite('/opt/homebrew/opt/sqlite/lib/libsqlite3.dylib')` before opening. See how the existing server uses it: `server/Database.js` around `loadExtension` (lines ~255-300) — find which SQL functions it provides and call one to prove it works.
3. **Hono on Bun.serve + JWT auth**: implement `GET /audiobookshelf/api/libraries` reproducing `server/controllers/LibraryController.js` `findAll` (ignore `include=stats`). Auth: validate the Bearer access token the same way the current server does (read `server/Auth.js`, `server/auth/TokenManager.js` — find JWT secret source, likely in DB `settings` table, and algorithm). Get a real token by logging in against the existing server OR by signing one with the same secret for an existing user. Compare JSON response with the current Node server's response for the same user (run old server per repo readme / `npm run dev`, port 3333, on a SEPARATE DB copy if it writes). Diff must be empty or explained.
4. **Socket.IO via @socket.io/bun-engine alongside Hono**: client connects (use `socket.io-client` script), emits `auth` with the token like `server/SocketAuthority.js` `authenticateSocket` does, server replies with the same event the current server emits on success (read the code). Check whether known issue socketio/socket.io#5394 (headers in allowRequest not reaching handshake) matters for this flow.
5. **Static/streaming**: serve one audio file with HTTP Range support via `Bun.file` (206 Partial Content, correct Content-Range). Any audio file on disk works.
6. **Node-isms**: quick check that these current deps import and basic-call under Bun: `nodemailer`, `openid-client` v6, `xml2js`, `htmlparser2`, `node-unrar-js`, and spawning `ffprobe` (binary at repo root of main checkout).

## Deliverable
Write `spike/REPORT.md`: table of checks with PASS/FAIL/PARTIAL, evidence, surprises, gotchas, and a recommendation (go / no-go / go-with-changes). Keep it under ~150 lines.
When done, reply with only: the path to REPORT.md and a one-line verdict.
