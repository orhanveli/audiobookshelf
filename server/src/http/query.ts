import type { Context } from 'hono'
import qs from 'qs'

/**
 * `req.query` as Express 4 builds it (extended query parser: `qs.parse(str, { allowPrototypes: true })`,
 * express/lib/utils.js:289), for handlers whose legacy code reads arrays or objects from it: `a=1&a=2`, `a[]=1`, `a[0]=1`, `a[b]=1`.
 * Hono's `c.req.query` / `c.req.queries` see `a[]` as a key named `a[]`.
 * Deviation: `qs@6.17.1` (pinned here) turns 21 or more `a[]=` values into an object keyed `'0'`...; legacy's `qs@6.11.0` made an array
 * of any length. Upstream's DoS fix, kept (PORTING, Server/config table).
 */
export function qsQuery(c: Context): Record<string, unknown> {
  return qs.parse(new URL(c.req.url).search.slice(1), { allowPrototypes: true })
}
