import { describe, expect, test } from 'bun:test'
import { compareKnown, imageSize, type Context } from '../src/known'
import type { Captured, ContractCase } from '../src/types'

const answer = (body: unknown, headers: Record<string, string> = {}): Captured => {
  const bytes = body instanceof Uint8Array ? body : new TextEncoder().encode(JSON.stringify(body))
  return { status: 200, headers: { 'content-type': 'application/json; charset=utf-8', 'content-length': String(bytes.length), ...headers }, body: bytes }
}
const get = (path: string, more: Partial<ContractCase> = {}): ContractCase => ({ name: path, method: 'GET', path, as: 'root', ...more })
type Ask = Context['ask']
const reason = async (a: Captured, b: Captured, c: ContractCase, ask: Ask = async () => undefined, ids: string[] = []) => {
  const r = await compareKnown(a, b, c, { since: 1_700_000_000_000, ids: new Set(ids), ask })
  return r.diffs.length ? 'differs' : r.reason
}
const list = (...rows: [id: string, size: number][]) => answer({ results: rows.map(([id, size]) => ({ id, size })), total: rows.length })

describe('compareKnown', () => {
  test('equal answers need no reason', async () => expect(await reason(list(['a', 1]), list(['a', 1]), get('/x'))).toBeUndefined())

  test('rows that compare equal may change places, rows with other sort values may not', async () => {
    const c = get('/api/libraries/l/items?sort=size')
    expect(await reason(list(['a', 1], ['b', 1]), list(['b', 1], ['a', 1]), c)).toStartWith('the order of rows')
    expect(await reason(list(['a', 1], ['b', 2]), list(['b', 2], ['a', 1]), c)).toBe('differs')
  })

  test('a changed value is never an order', async () => expect(await reason(list(['a', 1]), list(['a', 2]), get('/x'))).toBe('differs'))

  test('another header differs whatever the body', async () => {
    expect(await reason(list(['a', 1], ['b', 1]), answer({ results: [{ id: 'b', size: 1 }, { id: 'a', size: 1 }], total: 2 }, { 'cache-control': 'no-store' }), get('/x'))).toBe('differs')
  })

  test('an image may have other bytes, not another type, format or size', async () => {
    const [c, image] = [get('/cover'), (bytes: Uint8Array, type = 'image/webp') => answer(bytes, { 'content-type': type })]
    const u16 = (n: number) => [n >> 8, n & 255]
    const jpeg = (width: number, height: number, sof = 0xc0) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xc4, 0, 3, 9, 0xff, sof, 0, 17, 8, ...u16(height), ...u16(width), 3])
    const png = (width: number, height: number) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, ...u16(width), 0, 0, ...u16(height), 8])
    const riff = (kind: string, data: number[]) => new Uint8Array([...Buffer.from('RIFF....WEBP' + kind), 0, 0, 0, 0, ...data])
    const lossy = (width: number, height: number, quality = 0) => riff('VP8 ', [quality, 0, 0, 0x9d, 1, 0x2a, width & 255, width >> 8, height & 255, height >> 8])
    const lossless = (width: number, height: number) => {
      const bits = (width - 1) | ((height - 1) << 14)
      return riff('VP8L', [0x2f, bits & 255, (bits >> 8) & 255, (bits >> 16) & 255, bits >>> 24])
    }
    const extended = (width: number, height: number) => riff('VP8X', [0, 0, 0, 0, (width - 1) & 255, (width - 1) >> 8, 0, (height - 1) & 255, (height - 1) >> 8, 0])

    expect(await reason(image(lossy(400, 600, 1)), image(lossy(400, 600, 2)), c)).toStartWith('image bytes')
    const kinds = [jpeg(400, 600), jpeg(400, 600, 0xc2), png(400, 600), lossy(400, 600), lossless(400, 600), extended(400, 600)]
    expect(kinds.map(imageSize)).toEqual(['jpeg 400x600', 'jpeg 400x600', 'png 400x600', 'webp 400x600', 'webp 400x600', 'webp 400x600'])
    expect(await reason(image(lossy(400, 600)), image(lossy(400, 601)), c)).toBe('differs')
    expect(await reason(image(lossy(400, 600)), image(jpeg(400, 600)), c)).toBe('differs')
    expect(await reason(image(lossy(400, 600)), image(lossy(400, 600), 'image/jpeg'), c)).toBe('differs')
    expect(await reason(image(lossy(400, 600)), image(new Uint8Array()), c)).toBe('differs')
    // Nothing is known about bytes that are no image, so they are not called equal.
    expect(await reason(image(new Uint8Array([1])), image(new Uint8Array([2, 3])), c)).toBe('differs')
  })

  test('the size of a real cover is read', async () => {
    const cover = new Uint8Array(await Bun.file(`${import.meta.dir}/../fixtures/media/books/Author Two/Book Solo/cover.jpg`).arrayBuffer())
    expect(imageSize(cover)).toMatch(/^jpeg [1-9]\d*x[1-9]\d*$/)
  })

  test('the time a setup wrote is not compared, an older one is', async () => {
    const c = get('/x', { setup: [get('/y')] })
    expect(await reason(answer({ updatedAt: 1_700_000_000_005 }), answer({ updatedAt: 1_700_000_000_009 }), c)).toBeUndefined()
    expect(await reason(answer({ id: '9de1f3a7-d260-45c4-a085-606969b8ecac' }), answer({ id: 'd4aa7dea-f6fa-4d68-bb31-b288fcdb5a95' }), c)).toBeUndefined()
    expect(await reason(answer({ updatedAt: 1_600_000_000_005 }), answer({ updatedAt: 1_600_000_000_009 }), c)).toBe('differs')
  })

  test('a sorted list is found under its own key, and its sort values must be shown', async () => {
    const sessions = (...times: number[]) => answer({ sessions: times.map((timeListening) => ({ timeListening })) })
    expect(await reason(sessions(1, 2), sessions(2, 1), get('/api/sessions?sort=timeListening'))).toBe('differs')
    expect(await reason(list(['a', 1], ['b', 1]), list(['b', 1], ['a', 1]), get('/api/libraries/l/series?sort=lastBookAdded'))).toBe('differs')
    expect(await reason(list(['a', 1], ['b', 1]), list(['b', 1], ['a', 1]), get('/api/libraries/l/items?sort=progress'))).toStartWith('the order of rows')
  })

  test('statistics may leave out only what the user may not open', async () => {
    const stats = (...ids: string[]) => answer({ largestItems: ids.map((id) => ({ id, size: 1 })), longestItems: [] })
    const opens = (open: string[]): Ask => async (_, path) => (open.some((id) => path.endsWith(`/${id}`)) ? {} : undefined)
    const c = get('/api/libraries/l/stats', { as: 'guest' })
    expect(await reason(stats('a', 'hidden'), stats('a'), c, opens(['a']))).toStartWith('legacy lists the titles')
    expect(await reason(stats('a', 'b'), stats('a'), c, opens(['a', 'b']))).toBe('differs')
    expect(await reason(stats('a', 'b'), stats(), c, opens(['a', 'b']))).toBe('differs')
  })

  test('a cut page or search shows rows the other server has too', async () => {
    const all: Ask = async () => ({ results: [{ id: 'a', size: 1 }, { id: 'b', size: 1 }], book: [{ id: 'a' }, { id: 'b' }] })
    const page = (id: string) => answer({ results: [{ id, size: 1 }], total: 2 })
    const found = (id: string) => answer({ book: [{ id }] })
    for (const [c, one] of [[get('/api/libraries/l/items?limit=1&page=1'), page], [get('/api/libraries/l/search?q=x&limit=1'), found]] as const) {
      expect(await reason(one('a'), one('b'), c, all)).toStartWith('a page cut')
      expect(await reason(one('a'), one('stranger'), c, all)).toBe('differs')
    }
  })

  test('only the "discover" shelf is random', async () => {
    const shelves = (discover: string[], recent: string[]) => answer([{ id: 'recently-added', entities: recent.map((id) => ({ id, addedAt: id.length })) }, { id: 'discover', entities: discover.map((id) => ({ id })) }])
    const c = get('/api/libraries/l/personalized')
    expect(await reason(shelves(['a', 'b'], ['a', 'bb']), shelves(['b', 'c'], ['a', 'bb']), c)).toStartWith('the random')
    expect(await reason(shelves(['a', 'b'], ['a', 'bb']), shelves(['b', 'c'], ['bb', 'a']), c)).toBe('differs')
  })

  test('a missing etag differs', async () => {
    expect(await reason(answer({ results: [{ id: 'a' }, { id: 'b' }] }, { etag: 'x' }), answer({ results: [{ id: 'b' }, { id: 'a' }] }), get('/x'))).toBe('differs')
  })

  test('the id of a row that was there before the setup is compared', async () => {
    const [mine, old] = ['9de1f3a7-d260-45c4-a085-606969b8ecac', 'd4aa7dea-f6fa-4d68-bb31-b288fcdb5a95']
    expect(await reason(answer({ id: mine }), answer({ id: old }), get('/x', { setup: [get('/y')] }), undefined, [old])).toBe('differs')
  })
})
