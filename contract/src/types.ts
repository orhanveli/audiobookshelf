export type Actor = 'root' | 'admin' | 'user' | 'restricted' | 'guest' | 'apikey' | 'anon'

export interface ContractCase {
  name: string
  method: 'GET' | 'HEAD' | 'OPTIONS' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  /** Without the router base path; the runner prefixes it. */
  path: string
  as: Actor
  body?: unknown
  /** Extra request headers, names are case-insensitive. An `Authorization` here wins over the runner's Bearer token for `as` (so a case can send a bad or malformed one). */
  headers?: Record<string, string>
  /** JSON pointers allowed to differ. Add a reason comment next to each. For `dbTables` diffs the pointer is `/<table>/<rowIndex>/<column>`. */
  allow?: string[]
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
