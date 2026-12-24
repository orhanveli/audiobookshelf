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
   * get the same placeholders as `body`; an array value sends the field once per entry, in order. A file's `content` is sent as
   * given (UTF-8); `contentBase64` instead sends those decoded bytes (binary uploads).
   */
  multipart?: { fields?: Record<string, string | string[]>; files?: MultipartFile[] }
  /** Extra request headers, names are case-insensitive. An `Authorization` here wins over the runner's Bearer token for `as` (so a case can send a bad or malformed one). */
  headers?: Record<string, string>
}

export interface MultipartFile {
  field: string
  filename: string
  content?: string
  contentBase64?: string
}

/**
 * Table name -> regex sources applied to that table's string column values on both sides before the `dbTables` comparison
 * (each match becomes `<MASKED>`), for values that differ by construction (inodes and file times inside JSON columns). Add a
 * reason comment next to each entry, like `bodyMasks`.
 */
export type DbMasks = Record<string, string[]>

export interface ContractCase extends ContractRequest {
  name: string
  /** JSON pointers allowed to differ. Add a reason comment next to each. For `dbTables` diffs the pointer is `/<table>/<rowIndex>/<column>`. */
  allow?: string[]
  /** Send the request this many times and compare only the last response (rate limit cases). Use with `mutates`, the limiter state outlives the case. */
  repeat?: number
  mutates?: boolean
  /** Tables compared (rows ordered by rowid) after a mutating case. */
  dbTables?: string[]
  dbMasks?: DbMasks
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
  kind: 'status' | 'header' | 'body' | 'db' | 'file' | 'socket'
  path?: string
  legacy: unknown
  next: unknown
}

/** `'root'` is `/socket.io/`, `'base'` is `<ROUTER_BASE_PATH>/socket.io/`. */
export type SocketMount = 'root' | 'base'

export interface SocketClientSpec {
  /** `'anon'` connects without sending `auth`. */
  as: Actor
  /** Default `'base'`. */
  mount?: SocketMount
  /** Default: the client's default (polling, then upgrade). */
  transport?: 'websocket' | 'polling'
  /** Token sent with `auth` instead of the actor's access token (`{{refreshToken}}`, a literal bad token, `{{var:x}}`). */
  authToken?: string
}

export type SocketStep =
  /** Connect the named client and, unless `'anon'`, emit `auth` with its token. */
  | { connect: string }
  /** Placeholders as in HTTP bodies (`{{accessToken}}` is the emitting client's actor's). */
  | { client: string; emit: string; args?: unknown[] }
  /**
   * Wait for the next not yet awaited `event` on that client (default 5000 ms). Not received on the new server: a diff of
   * kind `socket`; on legacy: a harness error (the case is wrong).
   */
  | { client: string; waitFor: string; timeoutMs?: number }
  /** Sent to the same server; the response is not compared. */
  | { http: ContractRequest }
  | { disconnect: string }
  | { sleep: number }

export interface SocketCase {
  /** Starts with `'sockets: '`. */
  name: string
  clients: Record<string, SocketClientSpec>
  steps: SocketStep[]
  /** Events recorded per client (default: every event except the engine's own). */
  record?: Record<string, string[]>
  /** JSON pointers into the transcript `/<client>/<index>/args/...` allowed to differ; reason comment next to each, like `allow`. For `dbTables` diffs, `/<table>/<rowIndex>/<column>`. */
  allow?: string[]
  /** Wait after the last step before comparing (default 300 ms). */
  settleMs?: number
  mutates?: boolean
  pairGroup?: string
  env?: Record<string, string>
  setup?: ContractRequest[]
  dbTables?: string[]
  dbMasks?: DbMasks
}

/** Any case the runner runs: an HTTP case or a socket case (it has `steps`). */
export type AnyCase = ContractCase | SocketCase
export const isSocketCase = (c: AnyCase): c is SocketCase => 'steps' in c
