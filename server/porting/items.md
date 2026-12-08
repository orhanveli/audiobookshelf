# Deviations: items (A2)

Each row: what legacy does, what this server does, why. Anything not listed here or in the other `server/porting/*.md` files is meant to match legacy exactly; a contract diff that is not covered by a row is a bug. Format and rules: `server/PORTING.md` (Recipe step 8).

Plan 2 A2. The trailing-slash row moved here from the auth table: the cover worker decides it (`contract/cases/pending/cover-trailing-slash.ts`).

| Area | Legacy | Here | Why |
| --- | --- | --- | --- |
| Trailing slash on the public cover / author-image routes (N3, R30) | `Auth.ignorePatterns` is tested against `req.path`, which keeps the slash: `GET /api/items/<id>/cover/` needs a token (401 for anon). | The path loses its trailing slash before the `NO_AUTH` check (`http/base-path.ts`, `auth/middleware.ts`), so that request skips auth. | Not ported yet: the routes do not exist. The same public resource, so nothing is exposed. The Plan 2 items/cover worker decides; its dispatch must name `contract/cases/pending/cover-trailing-slash.ts`. |
