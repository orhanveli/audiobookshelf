import { getPathNoStrict } from 'hono/utils/url'

/**
 * Legacy (Server.js) prefixes every request URL that does not already start with the base path, so
 * `/api/x` and `/audiobookshelf/api/x` both route. Same plain `startsWith` check as legacy.
 * A trailing slash is dropped (Express non-strict routing: `/ping/` matches `/ping`). Hono ignores a custom
 * `getPath` when `strict: false`, so this does both.
 */
export const withBasePath =
  (basePath: string) =>
  (request: Request): string => {
    const path = getPathNoStrict(request)
    return path.startsWith(basePath) ? path : `${basePath}${path}`
  }
