// NOT registered in cases/index.ts. For the Plan 2 items/cover (and authors/image) worker: register it when those routes exist.
// Legacy tests `Auth.ignorePatterns` against `req.path`, which keeps a trailing slash, so `/api/items/<id>/cover/` does NOT
// match `/items/:id/cover` and needs a token (401 for anon). This server strips the trailing slash before its NO_AUTH check
// (`http/base-path.ts` + `auth/middleware.ts`), so the same request skips auth here. The resource is public either way, so
// nothing is exposed, but the status differs until the cover worker decides how to port the check (R30).
import type { ContractCase } from '../../src/types'

const ID = '00000000-0000-0000-0000-000000000000'

export const coverTrailingSlashPending: ContractCase[] = [
  { name: 'cover: GET with trailing slash needs auth, anon', method: 'GET', path: `/api/items/${ID}/cover/`, as: 'anon' },
  { name: 'cover: GET without trailing slash is public, anon', method: 'GET', path: `/api/items/${ID}/cover`, as: 'anon' },
  { name: 'authors image: GET with trailing slash needs auth, anon', method: 'GET', path: `/api/authors/${ID}/image/`, as: 'anon' }
]
