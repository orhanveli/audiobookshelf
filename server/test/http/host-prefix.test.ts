import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import type { AppEnv } from '../../src/app'
import { getRequestOrigin, originalHostPrefix } from '../../src/http/host-prefix'

async function run(routerBasePath: string, url: string, headers: Record<string, string> = {}) {
  const app = new Hono<AppEnv>()
  app.use(async (c, next) => {
    c.set('deps', { config: { routerBasePath } } as never)
    await next()
  })
  app.all('*', (c) => c.json({ origin: getRequestOrigin(c), prefix: originalHostPrefix(c) }))
  return (await (await app.request(url, { headers })).json()) as { origin: ReturnType<typeof getRequestOrigin>; prefix: string }
}

describe('originalHostPrefix (legacy Server.js: origin + base path only when the URL carried it)', () => {
  const headers = { 'x-forwarded-proto': 'https', host: 'abs.example' }
  test('URL with the base path', async () => expect((await run('/audiobookshelf', '/audiobookshelf/feed/x', headers)).prefix).toBe('https://abs.example/audiobookshelf'))
  test('URL without the base path (a reverse proxy strips it)', async () => expect((await run('/audiobookshelf', '/feed/x', headers)).prefix).toBe('https://abs.example'))
  test('served from the root', async () => expect((await run('', '/feed/x', headers)).prefix).toBe('https://abs.example'))
  test('the query string counts as part of the URL, like req.url', async () => expect((await run('/audiobookshelf', '/?x=/audiobookshelf', headers)).prefix).toBe('https://abs.example'))
})

// Cases of legacy test/server/utils/requestUtils.test.js
describe('getRequestOrigin (legacy utils/requestUtils.js)', () => {
  test('http by default, host header as sent', async () => {
    expect((await run('', '/', { host: 'books.example.com' })).origin).toEqual({ protocol: 'http', host: 'books.example.com', origin: 'http://books.example.com' })
  })
  test('the host keeps its port', async () => expect((await run('', '/', { host: 'abs.example:13378' })).origin.origin).toBe('http://abs.example:13378'))
  test('x-forwarded-proto https, in any case', async () => {
    expect((await run('', '/', { host: 'h', 'x-forwarded-proto': 'https' })).origin.protocol).toBe('https')
    expect((await run('', '/', { host: 'h', 'x-forwarded-proto': 'HTTPS' })).origin.protocol).toBe('https')
  })
  test('x-forwarded-proto http', async () => expect((await run('', '/', { host: 'h', 'x-forwarded-proto': 'http' })).origin.protocol).toBe('http'))
  test('a list such as "http, https" (Nginx Proxy Manager) is https', async () => expect((await run('', '/', { host: 'h', 'x-forwarded-proto': 'http, https' })).origin.protocol).toBe('https'))
  test('x-forwarded-host is not used (legacy reads the Host header only)', async () => expect((await run('', '/', { host: 'inner:3333', 'x-forwarded-host': 'abs.example' })).origin.host).toBe('inner:3333'))
  test('a TLS request is secure without the header', async () => expect((await run('', 'https://books.example.com/', { host: 'books.example.com' })).origin.protocol).toBe('https'))
})
