import { describe, expect, test } from 'bun:test'
import { BASE, logPrefix, logs, makeApp, useTempDir } from '../auth/helpers'
import { htmlDocument } from '../../src/http/not-found'

useTempDir()

// What finalhandler answers for a throwing handler in production: the HTML error page, nothing else.
const expectErrorPage = async (res: Response) => {
  expect(res.status).toBe(500)
  expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8')
  expect(res.headers.get('content-security-policy')).toBe("default-src 'none'")
  expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  expect(res.headers.has('etag')).toBe(false)
  expect(await res.text()).toBe(htmlDocument('Internal Server Error'))
}

describe('app.onError', () => {
  test('a handler that throws answers the finalhandler 500 page, not Hono\'s plain text', async () => {
    const { app } = await makeApp()
    app.get(`${BASE}/boom`, () => {
      throw new Error('kaboom')
    })
    await expectErrorPage(await app.request(`${BASE}/boom`))
  })

  test('a rejected async handler gets the same page', async () => {
    const { app } = await makeApp()
    app.get(`${BASE}/boom-async`, async () => {
      await Promise.resolve()
      throw new Error('async kaboom')
    })
    await expectErrorPage(await app.request(`${BASE}/boom-async`))
  })

  test('behind auth: a signed-in request to a throwing /api handler is the same page; the parity headers set before the handler are kept', async () => {
    const { app } = await makeApp()
    app.get(`${BASE}/api/boom`, () => {
      throw new Error('api kaboom')
    })
    const token = ((await (await app.request(`${BASE}/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'contract-admin-pw' }) })).json()) as { user: { accessToken: string } }).user.accessToken
    const res = await app.request(`${BASE}/api/boom`, { headers: { authorization: `Bearer ${token}` } })
    await expectErrorPage(res)
    expect(res.headers.get('referrer-policy')).toBe('no-referrer') // set by the parity middleware before the handler ran
  })

  test('the error is logged with the request and the error object (stack kept), and its text never reaches the client', async () => {
    const { app } = await makeApp()
    const error = new Error('secret detail')
    app.get(`${BASE}/boom`, () => {
      throw error
    })
    const res = await app.request(`${BASE}/boom?x=1`)
    expect(await res.text()).not.toContain('secret detail')
    expect(logs.error).toHaveBeenCalledWith(logPrefix('ERROR'), `[Server] Unhandled error in GET ${BASE}/boom`, error)
  })
})
