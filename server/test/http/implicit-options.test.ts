import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { implicitOptions } from '../../src/http/implicit-options'

// Expected values were produced by legacy/node_modules/express@4.18.2 (router/index.js sendOptionsResponse) over a real socket.
function build() {
  const app = new Hono()
  app.use(async (c, next) => next()) // middleware (method ALL) is not a route
  app.get('/a', (c) => c.text('a'))
  app.post('/a', (c) => c.text('a'))
  app.put('/b/:id', (c) => c.text('b'))
  app.on('HEAD', '/h', (c) => c.text('h'))
  app.get('/h', (c) => c.text('h'))
  app.delete('/x/*', (c) => c.text('x'))
  app.route('/sub', new Hono().patch('/p', (c) => c.text('p')))
  app.options('/own', (c) => c.text('mine'))
  app.get('/own', (c) => c.text('g'))
  app.notFound((c) => implicitOptions(app, c) ?? c.text('nf', 404))
  return app
}
const opt = (path: string) => build().request(path, { method: 'OPTIONS' })

describe('implicit OPTIONS (Express router sendOptionsResponse)', () => {
  test('Allow lists the other methods in registration order, GET adds HEAD, body equals Allow', async () => {
    const res = await opt('/a')
    expect(res.status).toBe(200)
    expect(res.headers.get('allow')).toBe('GET,HEAD,POST')
    expect(await res.text()).toBe('GET,HEAD,POST')
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8')
  })

  test.each([
    ['/b/42', 'PUT'], // route params
    ['/x/anything/deep', 'DELETE'], // wildcard
    ['/sub/p', 'PATCH'], // mounted sub-app
    ['/h', 'HEAD,GET'] // explicit HEAD is not duplicated; order is registration order
  ])('%s -> %s', async (path, allow) => {
    const res = await opt(path)
    expect(res.headers.get('allow')).toBe(allow)
    expect(await res.text()).toBe(allow)
  })

  test('an unmatched path falls through to the 404', async () => {
    expect((await opt('/nope')).status).toBe(404)
    expect((await opt('/b')).status).toBe(404)
  })

  test('only routes count: a path reachable by middleware alone gets the 404', async () => {
    expect((await build().request('/zzz', { method: 'OPTIONS' })).status).toBe(404)
  })

  test('an explicit OPTIONS route answers itself', async () => {
    expect(await (await opt('/own')).text()).toBe('mine')
  })

  test('only OPTIONS gets the implicit answer', async () => {
    expect((await build().request('/a', { method: 'PATCH' })).status).toBe(404)
  })
})
