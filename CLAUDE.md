# Audiobookshelf (fork)

## Worktrees

New worktrees are provisioned automatically: `.githooks/post-checkout` runs
`scripts/worktree-setup.sh`, which copies the gitignored files listed in
`.worktreeinclude` (`config/` with the SQLite DB, `metadata/`, `dev.js`, ffmpeg/ffprobe,
`libnusqlite3*`) from the main checkout. The DB is copied with `sqlite3 .backup`, so each
worktree has its own independent database. Existing files are never overwritten.

- One-time per clone, enable the hook: `git config core.hooksPath "$PWD/.githooks"`
- Worktree created without the hook (or with `--no-checkout`)? Run `scripts/worktree-setup.sh` inside it.
- `node_modules` is not copied: run `npm ci` (and `cd client && npm ci`) in the worktree.
- Add new local-only files to `.worktreeinclude`.

## Layout during the rewrite

- `legacy/`: old Node/Express/Vue 2 app. Read-only reference and parity oracle; do not add features.
- `server/`: new Bun + Hono + Drizzle backend.
- `client/`: new Nuxt 4 frontend.
- `contract/`: parity suite run against both legacy and new servers.
