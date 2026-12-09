import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import type { AppEnv } from '../../src/app'
import { expressEtag } from '../../src/http/etag'

// Expected values were produced by legacy/node_modules/etag@1.8.1 (weak) and express@4.18.2 over a real socket.
const app = new Hono<AppEnv>()
app.use(expressEtag)
app.get('/json', (c) => c.body('{"success":true}', 200, { 'content-type': 'application/json; charset=utf-8' }))
app.get('/ok', (c) => c.text('OK'))
app.get('/unicode', (c) => c.text('Öğretmen çğ'))
app.get('/empty', (c) => c.body(''))
app.get('/binary', (c) => c.body(new Uint8Array([0, 1, 2, 255])))
app.get('/nobody', (c) => c.body(null, 200))
app.get('/own', (c) => c.body('x', 200, { etag: '"mine"' }))
app.get('/modified', (c) => c.body('x', 200, { 'last-modified': 'Wed, 01 Jan 2025 00:00:00 GMT' }))
app.get('/missing', (c) => c.body('gone', 404))
app.get('/error', (c) => c.body('boom', 500))
app.post('/json', (c) => c.body('{"success":true}', 200, { 'content-type': 'application/json; charset=utf-8' }))

const JSON_ETAG = 'W/"10-oV4hJxRVSENxc/wX8+mA4/Pe4tA"'
const get = (path: string, headers: Record<string, string> = {}, method = 'GET') => app.request(path, { method, headers })

describe('HEAD (Express res.send sends the Content-Length of the body it leaves out)', () => {
  test('HEAD has the GET Content-Length and no body', async () => {
    const res = await get('/json', {}, 'HEAD')
    expect(res.headers.get('content-length')).toBe('16')
    expect(await res.text()).toBe('')
  })
})

describe('ETag value (etag@1.8.1, weak)', () => {
  test.each([
    ['/json', JSON_ETAG],
    ['/ok', 'W/"2-nOO9QiTIwXgNtWtBJezz8kv3SLc"'],
    ['/unicode', 'W/"f-fad73lijiClly2n6RsDssPSQEv0"'], // length is bytes, not characters
    ['/empty', 'W/"0-2jmj7l5rSw0yVb/vlWAYkK/YBwk"'],
    ['/binary', 'W/"4-xiwnkk9Mln9e3bGFDAkdVMeiq1g"']
  ])('%s', async (path, expected) => expect((await get(path)).headers.get('etag')).toBe(expected))

  test('a handler-provided ETag is kept', async () => expect((await get('/own')).headers.get('etag')).toBe('"mine"'))
  test('a response without a body gets none', async () => expect((await get('/nobody')).headers.get('etag')).toBeNull())
  test('POST and error statuses get one too (Express res.send does)', async () => {
    expect((await get('/json', {}, 'POST')).headers.get('etag')).toBe(JSON_ETAG)
    expect((await get('/missing')).headers.get('etag')).toMatch(/^W\/"/)
    expect((await get('/error')).headers.get('etag')).toMatch(/^W\/"/)
  })
})

describe('freshness (Express req.fresh / fresh@0.5.2)', () => {
  async function expectNotModified(res: Response) {
    expect(res.status).toBe(304)
    expect(res.headers.get('etag')).toBe(JSON_ETAG)
    expect(res.headers.get('content-type')).toBeNull()
    expect(res.headers.get('content-length')).toBeNull()
    expect(res.headers.get('transfer-encoding')).toBeNull()
    expect(await res.text()).toBe('')
  }
  const ok = async (res: Response) => {
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('{"success":true}')
  }

  test('If-None-Match with the weak tag is a 304', async () => expectNotModified(await get('/json', { 'if-none-match': JSON_ETAG })))
  test('the strong form of the tag matches too (weak comparison)', async () => expectNotModified(await get('/json', { 'if-none-match': JSON_ETAG.slice(2) })))
  test('a list containing the tag matches', async () => expectNotModified(await get('/json', { 'if-none-match': `"x", ${JSON_ETAG}` })))
  test('If-None-Match: * matches', async () => expectNotModified(await get('/json', { 'if-none-match': '*' })))
  test('only spaces are trimmed around list tokens (fresh parseTokenList); a tab-separated tag does not match', async () => {
    await ok(await get('/json', { 'if-none-match': `"x",\t${JSON_ETAG}` }))
    await expectNotModified(await get('/json', { 'if-none-match': `"x",  ${JSON_ETAG}  ` }))
  })
  test('HEAD is a 304 as well', async () => expectNotModified(await get('/json', { 'if-none-match': JSON_ETAG }, 'HEAD')))
  test('a different tag is a 200', async () => ok(await get('/json', { 'if-none-match': 'W/"nope"' })))
  test('POST is never a 304', async () => ok(await get('/json', { 'if-none-match': JSON_ETAG }, 'POST')))

  test.each(['no-cache', 'max-age=0, no-cache', 'NO-CACHE, max-age=0'.toLowerCase(), 'no-cache , no-store'])(
    'request Cache-Control %j forces a 200',
    async (cacheControl) => ok(await get('/json', { 'if-none-match': JSON_ETAG, 'cache-control': cacheControl }))
  )
  test.each(['no-cache-x', 'max-age=0', 'no-store'])('request Cache-Control %j does not', async (cacheControl) =>
    expectNotModified(await get('/json', { 'if-none-match': JSON_ETAG, 'cache-control': cacheControl }))
  )

  test('error statuses are never turned into a 304', async () => {
    const tag = (await get('/missing')).headers.get('etag')!
    expect((await get('/missing', { 'if-none-match': tag })).status).toBe(404)
  })

  test('If-Modified-Since against Last-Modified', async () => {
    expect((await get('/modified', { 'if-modified-since': 'Wed, 01 Jan 2025 00:00:00 GMT' })).status).toBe(304)
    expect((await get('/modified', { 'if-modified-since': 'Tue, 31 Dec 2024 00:00:00 GMT' })).status).toBe(200)
    // Both validators present: the tag must match as well as the date.
    const tag = (await get('/modified')).headers.get('etag')!
    expect((await get('/modified', { 'if-none-match': tag, 'if-modified-since': 'Wed, 01 Jan 2025 00:00:00 GMT' })).status).toBe(304)
    expect((await get('/modified', { 'if-none-match': 'W/"nope"', 'if-modified-since': 'Wed, 01 Jan 2025 00:00:00 GMT' })).status).toBe(200)
  })
})
