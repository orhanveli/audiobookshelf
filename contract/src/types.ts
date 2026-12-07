export type Actor = 'root' | 'admin' | 'user' | 'restricted' | 'guest' | 'apikey' | 'anon'

export interface ContractCase {
  name: string
  method: 'GET' | 'HEAD' | 'OPTIONS' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  /**
   * Without the router base path; the runner prefixes it. `{{accessToken}}` and `{{refreshToken}}` here, in `headers` and in
   * `body` become the tokens this server issued to the `as` actor at login (they differ per server); needs an actor other than `anon`.
   */
  path: string
  as: Actor
  body?: unknown
  /** Extra request headers, names are case-insensitive. An `Authorization` here wins over the runner's Bearer token for `as` (so a case can send a bad or malformed one). */
  headers?: Record<string, string>
  /** JSON pointers allowed to differ. Add a reason comment next to each. For `dbTables` diffs the pointer is `/<table>/<rowIndex>/<column>`. */
  allow?: string[]
  /** Send the request this many times and compare only the last response (rate limit cases). Use with `mutates`, the limiter state outlives the case. */
  repeat?: number
  mutates?: boolean
  /** Tables compared (rows ordered by rowid) after a mutating case. */
  dbTables?: string[]
}

export interface Captured {
  status: number
  /** Lower-cased names. Multiple set-cookie headers are joined with "\n". */
  headers: Record<string, string>
  body: Uint8Array
}

export interface Diff {
  kind: 'status' | 'header' | 'body' | 'db'
  path?: string
  legacy: unknown
  next: unknown
}
