import { Hono } from 'hono'
import type { AppEnv } from '../../app'
import type { AppDeps } from '../../deps'
import { json } from '../../http/json'
import { canAccessLibrary } from '../../auth/library-access'
import { requireLibraryAccess } from '../../http/permissions'
import { libraryToOldJSON } from '../../serializers/library'

/**
 * Ported from legacy `LibraryController` (`findAll`, `findOne`) and ApiRouter. Writes, `include=stats` and
 * `include=filterdata` and the `/libraries/:id/*` sub-resources are Plan 2 (see porting/libraries.md).
 */
export function libraryRoutes(deps: AppDeps): Hono<AppEnv> {
  return new Hono<AppEnv>()
    .get('/libraries', async (c) => {
      const user = c.get('user')!
      // An empty `librariesAccessible` without `accessAllLibraries` means no libraries, as in legacy.
      const all = await deps.libraries.getAllWithFolders()
      return json(c, { libraries: all.filter((lib) => canAccessLibrary(user, lib.id)).map((lib) => libraryToOldJSON(lib, lib.folders)) })
    })
    .get('/libraries/:id', requireLibraryAccess, (c) => {
      const library = c.get('library')!
      return json(c, libraryToOldJSON(library, library.folders))
    })
}
