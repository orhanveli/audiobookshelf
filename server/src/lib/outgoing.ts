// The requests to outside servers (feeds, metadata providers, covers, OpenID, Apprise) that a stop must not wait for.
const stop = new AbortController()

/** For the stop of the process: ends every outgoing request, and each later one at once. Their handlers see a failed request. */
export const abortOutgoing = (): void => stop.abort(new Error('The server is stopping'))

/** The signal of an outgoing request: its own, if it has one, and the stop's. */
export const outgoingSignal = (own?: AbortSignal | null): AbortSignal => (own ? AbortSignal.any([own, stop.signal]) : stop.signal)
