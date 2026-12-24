// The requests to outside servers (feeds, metadata providers, covers, OpenID, Apprise) that a stop must not wait for.
const REASON = 'The server is stopping'
const stop = new AbortController()
let stopping = false

/** The stop of the process has begun: the background services no longer do what a handler gives them. */
export const beginStop = (): void => void (stopping = true)
export const isStopping = (): boolean => stopping

/** Ends every outgoing request, and each later one at once. Their handlers see a failed `fetch` (a `TypeError`, which openid-client passes on as it is). */
export const abortOutgoing = (): void => stop.abort(new TypeError(REASON))

/** The signal of an outgoing request: its own, if it has one, and the stop's. */
export const outgoingSignal = (own?: AbortSignal | null): AbortSignal => (own ? AbortSignal.any([own, stop.signal]) : stop.signal)

/** Is this error, or text made from it, what `abortOutgoing` gave a request? The logger keeps it out of the errors. */
export const isStopReason = (value: unknown): boolean => (value instanceof Error ? value.message : typeof value === 'string' ? value : '').includes(REASON)
