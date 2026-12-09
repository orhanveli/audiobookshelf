# Spike part 2: Linux / Docker validation — THROWAWAY

Production target is a **Linux Docker container** (today: Alpine/musl, see repo `Dockerfile`). No macOS-specific code may remain in the app path.
Re-run the spike's runtime checks inside Linux containers. Same rules as BRIEF.md: work only in `spike/`, use DB copies in `spike/data/`, no commits, no pushes, no `docker push`, delete only by absolute paths under `spike/`.

## Steps
1. **Remove the macOS hardcode** in `src/db.ts`: call `Database.setCustomSQLite(process.env.SQLITE_CUSTOM_LIB_PATH)` only when that env var is set (macOS dev). Extension path comes only from `NUSQLITE3_PATH` env. No Homebrew paths or `.dylib` names in source.
2. **Dockerfile** `spike/Dockerfile`, base `oven/bun:<1.4.x>-alpine` (check Docker Hub for the right tag; pin it).
   Download nusqlite3 per arch exactly like the repo `Dockerfile` (lines ~40-50: `libnusqlite3-linux-musl-x64.zip` / `-arm64.zip` from mikiher/nunicode-sqlite v1.2) into `/usr/local/lib/nusqlite3/`. `apk add ffmpeg` for ffprobe. Copy `spike/src`, `package.json`, `bun.lock`; `bun install --production` (dev deps not needed at runtime).
3. Build and run for **linux/arm64** (native) AND **linux/amd64** (emulated via buildx/QEMU). If Bun fails under QEMU amd64 (e.g. illegal instruction / AVX), try the `-baseline` variant if one exists, and report exactly what happened — do not burn time beyond ~15 min on emulation issues.
4. In each container (mount a fresh DB copy from `spike/data/` read-write):
   - Check 2: `sqlite_version()`, `unaccent()`, Unicode `lower()`/`upper()` via `loadExtension(NUSQLITE3_PATH)`. Confirm `Database.setCustomSQLite` is NOT called.
   - Check 3: `GET /audiobookshelf/api/libraries` with a valid token → `cmp` against the `data/old.raw` captured earlier (byte-identical expected). Bad/no token → 401.
   - Check 4: run `src/socket-client.ts` from the host against the container port: both socket paths × websocket/polling, `auth` → `init`, bad token → `auth_failed`.
   - Check 5: Range requests (mount one audio file read-only): no Range / `bytes=0-99` / `bytes=-500` / out-of-range 416.
   - Check 6 (light): `bun src/check6.ts` inside the container, incl. ffprobe via `Bun.spawn` on the Alpine ffmpeg package.
5. Note image size and container cold-start time (process start → first 200).
6. Stop and remove the containers you started; keep images only if small, and list them.

## Deliverable
Append a `## Linux / Docker` section to `spike/REPORT.md`: table per arch × check (PASS/FAIL/PARTIAL + evidence), the pinned base image tag, image size, gotchas, and an updated overall verdict.
When done, reply with only: the path to REPORT.md and a one-line verdict.
