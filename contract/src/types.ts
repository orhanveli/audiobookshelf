export type Actor = 'root' | 'admin' | 'user' | 'restricted' | 'guest' | 'tagged' | 'apikey' | 'anon'

/** One HTTP request of a case, also used for `setup`. */
export interface ContractRequest {
  method: 'GET' | 'HEAD' | 'OPTIONS' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  /**
   * Without the router base path; the runner prefixes it. `{{accessToken}}` and `{{refreshToken}}` here, in `headers` and in
   * `body` become the tokens this server issued to the `as` actor at login (they differ per server); needs an actor other than `anon`.
   * `{{stubOrigin}}` (same places, and in `setup`) becomes the origin of the stub server, which the run starts when a selected case uses it.
   * `{{setup.<n>.<key>…}}` (same places, and in a later `setup` request) becomes the string or number at that key path of the JSON
   * this server answered to the case's setup request `n` (README, Case fields).
   */
  path: string
  as: Actor
  body?: unknown
  /**
   * A `multipart/form-data` body instead of `body` (the runner lets `fetch` set the content type and its boundary). Field values
   * get the same placeholders as `body`; an array value sends the field once per entry, in order. File contents are sent as given (UTF-8).
   */
  multipart?: { fields?: Record<string, string | string[]>; files?: Array<{ field: string; filename: string; content: string }> }
  /** Extra request headers, names are case-insensitive. An `Authorization` here wins over the runner's Bearer token for `as` (so a case can send a bad or malformed one). */
  headers?: Record<string, string>
}

export interface ContractCase extends ContractRequest {
  name: string
  /** JSON pointers allowed to differ. Add a reason comment next to each. For `dbTables` diffs the pointer is `/<table>/<rowIndex>/<column>`. */
  allow?: string[]
  /** Send the request this many times and compare only the last response (rate limit cases). Use with `mutates`, the limiter state outlives the case. */
  repeat?: number
  mutates?: boolean
  /** Tables compared (rows ordered by rowid) after a mutating case. */
  dbTables?: string[]
  /**
   * Environment variables for both servers in this case (`ALLOW_CORS`, `ALLOW_IFRAME`, ...), on top of the harness's own.
   * The harness's variables (PORT, CONFIG_PATH, ...) cannot be set here. A case with `env` gets a fresh server pair.
   */
  env?: Record<string, string>
  /**
   * Requests sent to both servers, in order, after login and before the case (e.g. a PATCH of the server settings).
   * A status >= 400 fails the run: it means the case is broken, not that the servers differ. A case with `setup` gets a fresh server pair.
   */
  setup?: ContractRequest[]
  /**
   * Isolated cases (`mutates`, `env`, `setup`) with the same `pairGroup` share one fresh server pair and run in file order.
   * The author asserts they compose (later cases see the state earlier ones left). Members must have the same `env`.
   */
  pairGroup?: string
  /**
   * Name -> JSON pointer into this case's response body. Each server's value is saved and fills `{{var:<name>}}` in the `path`,
   * `headers` and `body` of later cases on the same server pair (a `pairGroup`, or the shared read-only pair), for ids a
   * server makes up (a playback session id). A missing value fails the run.
   */
  capture?: Record<string, string>
  /** Paths under `<MEDIA>/` or `<METADATA>/` compared after a mutating case: existence on both servers, then bytes. */
  files?: string[]
  /**
   * Header name -> regex source. Matches in that header's value become `<MASKED>` on both sides before comparing, for random
   * values inside a compared header (the OIDC `state` in a `location`). Add a reason comment next to each, like `allow`.
   */
  headerMasks?: Record<string, string>
  /**
   * Regex sources applied to a non-JSON text body (XML, HTML, plain text) on both sides before comparing; matches become
   * `<MASKED>`. For values legacy computes per request (the RSS `<lastBuildDate>`). Add a reason comment next to each, like `allow`.
   */
  bodyMasks?: string[]
}

export interface Captured {
  status: number
  /** Lower-cased names. Multiple set-cookie headers are joined with "\n". */
  headers: Record<string, string>
  body: Uint8Array
}

export interface Diff {
  kind: 'status' | 'header' | 'body' | 'db' | 'file'
  path?: string
  legacy: unknown
  next: unknown
}
