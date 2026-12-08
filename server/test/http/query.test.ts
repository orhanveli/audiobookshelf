import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { qsQuery } from '../../src/http/query'

const parse = async (search: string): Promise<Record<string, unknown>> => {
  const app = new Hono().get('/x', (c) => c.json(qsQuery(c)))
  return (await app.request(`/x${search}`)).json() as Promise<Record<string, unknown>>
}

describe('qsQuery (Express 4 extended query parser)', () => {
  test('arrays and objects', async () => {
    expect(await parse('?a[]=1&a[]=2')).toEqual({ a: ['1', '2'] })
    expect(await parse('?limit[]=-1')).toEqual({ limit: ['-1'] })
    expect(await parse('?limit[0]=5')).toEqual({ limit: ['5'] })
    expect(await parse('?x[y]=1')).toEqual({ x: { y: '1' } })
  })
  test('a repeated key is an array, a single one a string', async () => {
    expect(await parse('?a=1&a=2&b=3')).toEqual({ a: ['1', '2'], b: '3' })
  })
  test('no query string', async () => expect(await parse('')).toEqual({}))
  test('percent-decoding and plus', async () => expect(await parse('?q=a%20b+c&%E2%82%AC=1')).toEqual({ q: 'a b c', '€': '1' }))

  // Deviation (PORTING Server/config table): legacy's qs@6.11.0 made an array of any length, qs@6.17.1 caps `arrayLimit` at 20.
  test('20 `a[]=` values are an array, 21 become an object keyed by index', async () => {
    const values = (n: number) => Array.from({ length: n }, (_, i) => String(i))
    const query = (n: number) => `?${values(n).map((v) => `a[]=${v}`).join('&')}`
    expect(await parse(query(20))).toEqual({ a: values(20) })
    expect(await parse(query(21))).toEqual({ a: Object.fromEntries(values(21).map((v) => [v, v])) })
  })

  test('allowPrototypes: a key named like an Object.prototype member is kept (Express passes it on too)', async () => {
    const app = new Hono().get('/x', (c) => c.json({ own: Object.hasOwn(qsQuery(c), 'hasOwnProperty') }))
    expect(await (await app.request('/x?hasOwnProperty=1')).json()).toEqual({ own: true })
  })
  test('__proto__ does not pollute', async () => {
    await parse('?__proto__[polluted]=1&a[__proto__][polluted]=1')
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })
})
