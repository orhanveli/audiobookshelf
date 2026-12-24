/**
 * Preloaded into the Bun server under test (`startServers({ preload })`): the Turkish book providers get the answers recorded
 * in server/test/fixtures/providers, 127.0.0.1 (the stub server) is reached as usual, and any other host fails, so no request
 * leaves the machine.
 */
import dns from 'node:dns'
import { readFileSync } from 'node:fs'

interface Recorded {
  url: string
  status: number
  contentType: string
  body: string
}

const recorded = new Map<string, Recorded>()
for (const provider of ['storytel', 'dr', 'kitapyurdu']) {
  const file = new URL(`../../server/test/fixtures/providers/${provider}/search.json`, import.meta.url)
  for (const answer of (JSON.parse(readFileSync(file, 'utf8')) as { requests: Recorded[] }).requests) recorded.set(answer.url, answer)
}

const realFetch = globalThis.fetch
const localFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const url = input instanceof Request ? input.url : String(input)
  const answer = recorded.get(url)
  if (answer) return new Response(answer.body, { status: answer.status, headers: { 'content-type': answer.contentType } })
  if (new URL(url).hostname !== '127.0.0.1') throw new Error(`no network in the browser tests: ${url}`)
  return realFetch(input, init)
}
globalThis.fetch = Object.assign(localFetch, { preconnect: realFetch.preconnect })

// Guarded downloads (`lib/safe-fetch.ts`: covers, feeds, episodes) resolve the host themselves and use node's http client.
dns.promises.lookup = (async (host: string) => {
  throw new Error(`no network in the browser tests: ${host}`)
}) as unknown as typeof dns.promises.lookup
