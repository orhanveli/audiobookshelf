# Audiobookshelf (fork)

## Worktrees

New worktrees are provisioned automatically: `.githooks/post-checkout` runs
`scripts/worktree-setup.sh`, which copies the gitignored files listed in
`.worktreeinclude` (`config/` with the SQLite DB, `metadata/`, ffmpeg/ffprobe,
`libnusqlite3*`) from the main checkout. The DB is copied with `sqlite3 .backup`, so each
worktree has its own independent database. Existing files are never overwritten.

- One-time per clone, enable the hook: `git config core.hooksPath "$PWD/.githooks"`
- Worktree created without the hook (or with `--no-checkout`)? Run `scripts/worktree-setup.sh` inside it.
- `node_modules` is not copied. In the worktree run `bun install` at the root (workspaces: `server`, `contract`, `client`), then `scripts/fetch-legacy.sh && cd legacy && npm ci && npm run build:server` (the server tests and the contract suite import built legacy code).
- Add new local-only files to `.worktreeinclude`.

## Layout

- `server/`: Bun + Hono + Drizzle backend.
- `client/`: React SPA (Vite, shadcn/ui, TanStack Query/Router, Zustand; same look as legacy). Conventions: `client/PORTING.md`.
- `contract/`: parity suite run against both the legacy and the new server.
- `docs/api/`: OpenAPI description of the HTTP API and of custom metadata providers.
- `legacy/`: not in Git. `scripts/fetch-legacy.sh` unpacks the old Node/Express/Vue 2 app from the tag `v2.38.0`. Read-only reference and parity oracle; never commit it.

Status of the plans: `docs/superpowers/plans/2026-12-07-modernization-roadmap.md`. Porting conventions for the backend: `server/PORTING.md` (read its Conventions block first). Spike evidence behind the stack choice: `docs/superpowers/spikes/2026-12-07-bun-hono-drizzle/REPORT.md`.
