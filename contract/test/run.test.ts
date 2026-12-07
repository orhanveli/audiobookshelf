import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { capture } from '../src/run'
import type { ServerHandle } from '../src/servers'
import type { ContractCase } from '../src/types'

// Echo server: the request as the server saw it, so we can assert what `capture` really sent.
let echo: ReturnType<typeof Bun.serve>
let handle: ServerHandle
beforeAll(() => {
  echo = Bun.serve({
    port: 0,
    // x-seen-method makes the method visible on HEAD too (no body).
    fetch: async (req) => Response.json({ method: req.method, url: req.url, body: await req.text(), headers: [...req.headers.entries()].filter(([k]) => ['authorization', 'origin', 'content-type', 'x-a', 'cookie'].includes(k)) }, { headers: { 'x-seen-method': req.method } })
  })
  handle = { name: 'legacy', baseUrl: `http://127.0.0.1:${echo.port}`, configDir: '/c', metadataDir: '/m', logFile: '/l', pid: 0 }
})
afterAll(() => echo.stop(true))

const kase = (over: Partial<ContractCase> = {}): ContractCase => ({ name: 't', method: 'GET', path: '/x', as: 'root', ...over })
const sent = async (c: ContractCase) => JSON.parse(new TextDecoder().decode((await capture(handle, { root: 'runner-token', 'refresh:root': 'refresh-1' }, c)).body)) as { method: string; url: string; body: string; headers: [string, string][] }

describe('capture', () => {
  test.each(['OPTIONS', 'HEAD'] as const)('sends %s', async (method) => {
    const res = await capture(handle, {}, kase({ method, as: 'anon' }))
    expect(res.status).toBe(200)
    expect(res.headers['x-seen-method']).toBe(method) // the echo server answers any method, so check what it received
  })

  test('OPTIONS reaches the server with its method and Origin header', async () => {
    const r = await sent(kase({ method: 'OPTIONS', as: 'anon', headers: { Origin: 'capacitor://localhost' } }))
    expect(r.method).toBe('OPTIONS')
    expect(Object.fromEntries(r.headers)).toEqual({ origin: 'capacitor://localhost' })
  })

  test('the runner adds a Bearer token for a logged-in actor and none for anon', async () => {
    expect(Object.fromEntries((await sent(kase())).headers)).toEqual({ authorization: 'Bearer runner-token' })
    expect((await sent(kase({ as: 'anon' }))).headers).toEqual([])
  })

  test('a case Authorization in any casing wins over the runner token and is sent once', async () => {
    for (const name of ['Authorization', 'AUTHORIZATION', 'authorization']) {
      const r = await sent(kase({ headers: { [name]: 'Bearer from-case' } }))
      expect(r.headers.filter(([k]) => k === 'authorization')).toEqual([['authorization', 'Bearer from-case']])
    }
  })

  test('a case Authorization is kept for anon too, and other header names are case-insensitive', async () => {
    const r = await sent(kase({ method: 'POST', as: 'anon', headers: { Authorization: 'Basic x', 'X-A': '1' }, body: { a: 1 } }))
    expect(Object.fromEntries(r.headers)).toEqual({ authorization: 'Basic x', 'x-a': '1', 'content-type': 'application/json' })
  })
})

describe('token placeholders', () => {
  test('{{accessToken}} and {{refreshToken}} are filled in path, headers and body from the actor\'s tokens', async () => {
    const r = await sent(kase({ method: 'POST', path: '/p?token={{accessToken}}', headers: { cookie: 'refresh_token={{refreshToken}}' }, body: { t: '{{refreshToken}}', a: '{{accessToken}}' } }))
    expect(r.url).toEndWith('/p?token=runner-token')
    expect(Object.fromEntries(r.headers).cookie).toBe('refresh_token=refresh-1')
    expect(JSON.parse(r.body)).toEqual({ t: 'refresh-1', a: 'runner-token' })
  })

  test('a placeholder without a token for the actor is an error, not an empty string', async () => {
    await expect(capture(handle, {}, kase({ as: 'anon', headers: { 'x-a': '{{refreshToken}}' } }))).rejects.toThrow('no refreshToken for actor anon')
    await expect(capture(handle, { root: 'runner-token' }, kase({ headers: { 'x-a': '{{refreshToken}}' } }))).rejects.toThrow('no refreshToken for actor root')
  })
})
