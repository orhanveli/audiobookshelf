/**
 * Preloaded into the Bun server under test (`startServers({ preload })`): the Turkish book providers get the answers recorded
 * in server/test/fixtures/providers, 127.0.0.1 (the stub server) is reached as usual, and any other host fails, by name or by
 * address. Covered is what the server uses: `fetch`, node's http client, sockets (nodemailer) and their name lookups.
 */
import dns from 'node:dns'
import { readFileSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'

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

const refuse = (host: string) => new Error(`no network in the browser tests: ${host}`)

// Guarded downloads (`lib/safe-fetch.ts`: covers, feeds, episodes) and nodemailer resolve names themselves.
dns.promises.lookup = (() => Promise.reject(refuse('name lookup'))) as unknown as typeof dns.promises.lookup
dns.lookup = ((_host: string, ...rest: unknown[]) => (rest.at(-1) as (error: Error) => void)(refuse('name lookup'))) as unknown as typeof dns.lookup
dns.Resolver.prototype.resolve4 = dns.Resolver.prototype.resolve6 = ((_host: string, done: (error: Error) => void) => done(refuse('name lookup'))) as unknown as typeof dns.resolve4

// A literal address needs no lookup. Downloads use node's http client, nodemailer a socket.
for (const client of [http, https]) {
  const request = client.request
  client.request = ((url: URL, ...rest: unknown[]) => {
    if (url.hostname !== '127.0.0.1') throw refuse(url.hostname)
    return (request as (...args: unknown[]) => http.ClientRequest)(url, ...rest)
  }) as typeof client.request
}
const connect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
  // `(port, host)`, `(options)`, or node's own normalized `([options, callback])`.
  const first = (Array.isArray(args[0]) ? args[0][0] : args[0]) as net.TcpNetConnectOpts | number
  const host = typeof first === 'object' ? first.host : args[1]
  if (host !== '127.0.0.1') {
    queueMicrotask(() => this.destroy(refuse(String(host))))
    return this
  }
  return (connect as (...args: unknown[]) => net.Socket).apply(this, args)
} as typeof connect
