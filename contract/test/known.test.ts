import { describe, expect, test } from 'bun:test'
import { compareKnown } from '../src/known'
import type { Captured, ContractCase } from '../src/types'

const answer = (body: unknown, headers: Record<string, string> = {}): Captured => {
  const bytes = body instanceof Uint8Array ? body : new TextEncoder().encode(JSON.stringify(body))
  return { status: 200, headers: { 'content-type': 'application/json; charset=utf-8', 'content-length': String(bytes.length), ...headers }, body: bytes }
}
const get = (path: string, more: Partial<ContractCase> = {}): ContractCase => ({ name: path, method: 'GET', path, as: 'root', ...more })
const reason = (a: Captured, b: Captured, c: ContractCase) => {
  const r = compareKnown(a, b, c, 1_700_000_000_000)
  return r.diffs.length ? 'differs' : r.reason
}
const list = (...rows: [id: string, size: number][]) => answer({ results: rows.map(([id, size]) => ({ id, size })), total: rows.length })

describe('compareKnown', () => {
  test('equal answers need no reason', () => expect(reason(list(['a', 1]), list(['a', 1]), get('/x'))).toBeUndefined())

  test('rows that compare equal may change places, rows with other sort values may not', () => {
    const c = get('/api/libraries/l/items?sort=size')
    expect(reason(list(['a', 1], ['b', 1]), list(['b', 1], ['a', 1]), c)).toStartWith('the order of rows')
    expect(reason(list(['a', 1], ['b', 2]), list(['b', 2], ['a', 1]), c)).toBe('differs')
  })

  test('a changed value is never an order', () => expect(reason(list(['a', 1]), list(['a', 2]), get('/x'))).toBe('differs'))

  test('another header differs whatever the body', () => {
    expect(reason(list(['a', 1], ['b', 1]), answer({ results: [{ id: 'b', size: 1 }, { id: 'a', size: 1 }], total: 2 }, { 'cache-control': 'no-store' }), get('/x'))).toBe('differs')
  })

  test('an image may have other bytes, not another type or none', () => {
    const image = (bytes: number[], type = 'image/webp') => answer(new Uint8Array(bytes), { 'content-type': type })
    expect(reason(image([1]), image([2, 3]), get('/cover'))).toStartWith('image bytes')
    expect(reason(image([1]), image([2], 'image/jpeg'), get('/cover'))).toBe('differs')
    expect(reason(image([1]), image([]), get('/cover'))).toBe('differs')
  })

  test('the time a setup wrote is not compared, an older one is', () => {
    const c = get('/x', { setup: [get('/y')] })
    expect(reason(answer({ updatedAt: 1_700_000_000_005 }), answer({ updatedAt: 1_700_000_000_009 }), c)).toBeUndefined()
    expect(reason(answer({ id: '9de1f3a7-d260-45c4-a085-606969b8ecac' }), answer({ id: 'd4aa7dea-f6fa-4d68-bb31-b288fcdb5a95' }), c)).toBeUndefined()
    expect(reason(answer({ updatedAt: 1_600_000_000_005 }), answer({ updatedAt: 1_600_000_000_009 }), c)).toBe('differs')
  })
})
