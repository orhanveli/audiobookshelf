import { describe, expect, test } from 'bun:test'
import { compareResponses, diffParsed, normalizeCaptured, replaceRoots } from '../src/compare'
import type { Captured, ContractCase } from '../src/types'

const enc = (s: string) => new TextEncoder().encode(s)
const JSON_CT = 'application/json; charset=utf-8'
const res = (body: string, over: Partial<Captured> = {}): Captured => ({
  status: 200,
  headers: { 'content-type': JSON_CT },
  body: enc(body),
  ...over
})
const kase = (over: Partial<ContractCase> = {}): ContractCase => ({ name: 't', method: 'GET', path: '/x', as: 'root', ...over })

describe('compareResponses', () => {
  test('identical JSON has no diffs', () => {
    expect(compareResponses(res('{"a":1,"b":[2]}'), res('{"a":1,"b":[2]}'), kase())).toEqual([])
  })

  test('same keys in a different order is one body diff', () => {
    const diffs = compareResponses(res('{"a":1,"b":2}'), res('{"b":2,"a":1}'), kase())
    expect(diffs.map((d) => d.kind)).toEqual(['body'])
  })

  test('same keys in a different order still differs when allow is set (order-sensitive)', () => {
    const diffs = compareResponses(res('{"a":1,"b":2,"t":1}'), res('{"b":2,"a":1,"t":9}'), kase({ allow: ['/t'] }))
    expect(diffs.map((d) => d.kind)).toEqual(['body'])
  })

  test('differing value at an allowed pointer is ignored', () => {
    const a = res('{"user":{"token":"x","name":"n"}}')
    const b = res('{"user":{"token":"y","name":"n"}}')
    expect(compareResponses(a, b, kase({ allow: ['/user/token'] }))).toEqual([])
  })

  test('differing value outside the allowed pointers is reported with its path', () => {
    const a = res('{"user":{"token":"x","name":"n"}}')
    const b = res('{"user":{"token":"y","name":"m"}}')
    const diffs = compareResponses(a, b, kase({ allow: ['/user/token'] }))
    expect(diffs).toEqual([{ kind: 'body', path: '/user/name', legacy: 'n', next: 'm' }])
  })

  test('allowed pointer works inside arrays', () => {
    const a = res('{"items":[{"id":"a","n":1}]}')
    const b = res('{"items":[{"id":"b","n":1}]}')
    expect(compareResponses(a, b, kase({ allow: ['/items/0/id'] }))).toEqual([])
  })

  test('500 vs 200 is a status diff', () => {
    const diffs = compareResponses(res('{}', { status: 500 }), res('{}'), kase())
    expect(diffs).toContainEqual({ kind: 'status', legacy: 500, next: 200 })
  })

  test('missing JSON charset on one side is a header diff', () => {
    const b = res('{}', { headers: { 'content-type': 'application/json' } })
    const diffs = compareResponses(res('{}'), b, kase())
    expect(diffs).toEqual([{ kind: 'header', path: 'content-type', legacy: JSON_CT, next: 'application/json' }])
  })

  test('etag is compared by presence, not value', () => {
    const a = res('{}', { headers: { 'content-type': JSON_CT, etag: 'W/"1"' } })
    const b = res('{}', { headers: { 'content-type': JSON_CT, etag: 'W/"2"' } })
    expect(compareResponses(a, b, kase())).toEqual([])
    const c = res('{}')
    expect(compareResponses(a, c, kase()).map((d) => d.path)).toEqual(['etag'])
  })

  test('set-cookie compares names and flags, not values', () => {
    const cookie = (v: string) => ({ 'content-type': JSON_CT, 'set-cookie': `refresh_token=${v}; Max-Age=60; Path=/; Expires=Wed, 01 Jan 2031 00:00:00 GMT; HttpOnly; SameSite=Lax` })
    expect(compareResponses(res('{}', { headers: cookie('aaa') }), res('{}', { headers: cookie('bbb') }), kase())).toEqual([])
    const noHttpOnly = { 'content-type': JSON_CT, 'set-cookie': 'refresh_token=bbb; Max-Age=60; Path=/; SameSite=Lax' }
    expect(compareResponses(res('{}', { headers: cookie('aaa') }), res('{}', { headers: noHttpOnly }), kase()).map((d) => d.path)).toEqual(['set-cookie'])
  })

  test('the legacy-only connect.sid cookie is ignored by name; every other cookie difference still counts', () => {
    const withSid = { 'content-type': JSON_CT, 'set-cookie': 'connect.sid; Path=/; HttpOnly\nrefresh_token=v; Max-Age=60; Path=/; HttpOnly' }
    const without = { 'content-type': JSON_CT, 'set-cookie': 'refresh_token=w; Max-Age=60; Path=/; HttpOnly' }
    expect(compareResponses(res('{}', { headers: withSid }), res('{}', { headers: without }), kase())).toEqual([])
    // connect.sid alone on one side, nothing on the other
    expect(compareResponses(res('{}', { headers: { 'content-type': JSON_CT, 'set-cookie': 'connect.sid; Path=/; HttpOnly' } }), res('{}'), kase())).toEqual([])
    // a refresh_token difference next to it is still reported
    const noMaxAge = { 'content-type': JSON_CT, 'set-cookie': 'refresh_token=w; Path=/; HttpOnly' }
    expect(compareResponses(res('{}', { headers: withSid }), res('{}', { headers: noMaxAge }), kase()).map((d) => d.path)).toEqual(['set-cookie'])
    // a missing refresh_token is still reported, and so is a similarly named cookie
    expect(compareResponses(res('{}', { headers: withSid }), res('{}'), kase()).map((d) => d.path)).toEqual(['set-cookie'])
    const lookalike = { 'content-type': JSON_CT, 'set-cookie': 'connect.sid2=v; Path=/' }
    expect(compareResponses(res('{}', { headers: lookalike }), res('{}'), kase()).map((d) => d.path)).toEqual(['set-cookie'])
  })

  test('set-cookie compares Max-Age values but ignores the time-dependent Expires value', () => {
    const cookie = (maxAge: string, expires: string) => ({ 'content-type': JSON_CT, 'set-cookie': `refresh_token=v; Max-Age=${maxAge}; Path=/; Expires=${expires}; HttpOnly` })
    const exp = (d: string) => `${d} Jan 2031 00:00:00 GMT`
    expect(compareResponses(res('{}', { headers: cookie('60', exp('01')) }), res('{}', { headers: cookie('60', exp('02')) }), kase())).toEqual([])
    expect(compareResponses(res('{}', { headers: cookie('60', exp('01')) }), res('{}', { headers: cookie('61', exp('01')) }), kase()).map((d) => d.path)).toEqual(['set-cookie'])
    // Expires present on one side only is still a difference.
    const noExpires = { 'content-type': JSON_CT, 'set-cookie': 'refresh_token=v; Max-Age=60; Path=/; HttpOnly' }
    expect(compareResponses(res('{}', { headers: cookie('60', exp('01')) }), res('{}', { headers: noExpires }), kase()).map((d) => d.path)).toEqual(['set-cookie'])
  })

  test.each(['x-content-type-options', 'x-powered-by', 'ratelimit-policy', 'ratelimit-limit', 'ratelimit-remaining', 'location', 'content-disposition', 'www-authenticate', 'content-encoding', 'vary', 'allow', 'access-control-allow-origin', 'access-control-allow-credentials', 'access-control-expose-headers'])('%s is compared exactly', (h) => {
    const a = res('{}', { headers: { 'content-type': JSON_CT, [h]: 'one' } })
    expect(compareResponses(a, res('{}', { headers: { 'content-type': JSON_CT, [h]: 'two' } }), kase())).toEqual([{ kind: 'header', path: h, legacy: 'one', next: 'two' }])
    // present on one side only
    expect(compareResponses(a, res('{}'), kase())).toEqual([{ kind: 'header', path: h, legacy: 'one', next: undefined }])
    expect(compareResponses(a, a, kase())).toEqual([])
  })

  test('a header carrying each server\'s own root compares equal after normalizing (location)', () => {
    const l = normalizeCaptured(res('{}', { headers: { 'content-type': JSON_CT, location: '/tmp/x/legacy/config/a' } }), { '/tmp/x/legacy/config': '<CONFIG>' })
    const n = normalizeCaptured(res('{}', { headers: { 'content-type': JSON_CT, location: '/tmp/x/next/config/a' } }), { '/tmp/x/next/config': '<CONFIG>' })
    expect(compareResponses(l, n, kase())).toEqual([])
  })

  test.each(['ratelimit-reset', 'retry-after'])('%s is compared as present + whole seconds, not by value', (h) => {
    const w = (v?: string) => res('{}', { headers: v === undefined ? { 'content-type': JSON_CT } : { 'content-type': JSON_CT, [h]: v } })
    expect(compareResponses(w('897'), w('900'), kase())).toEqual([])
    expect(compareResponses(w('897'), w(), kase())).toEqual([{ kind: 'header', path: h, legacy: '897', next: undefined }])
    expect(compareResponses(w(), w('5'), kase())).toEqual([{ kind: 'header', path: h, legacy: undefined, next: '5' }])
    expect(compareResponses(w('897'), w('soon'), kase())).toEqual([{ kind: 'header', path: h, legacy: '897', next: 'soon' }])
  })

  test('csp, referrer-policy and cache-control are compared exactly', () => {
    const h = (csp: string) => ({ 'content-type': JSON_CT, 'content-security-policy': csp, 'referrer-policy': 'no-referrer', 'cache-control': 'no-cache' })
    const diffs = compareResponses(res('{}', { headers: h("frame-ancestors 'self'") }), res('{}', { headers: h("frame-ancestors 'none'") }), kase())
    expect(diffs.map((d) => d.path)).toEqual(['content-security-policy'])
  })

  test('non-JSON bodies are byte-exact even when allow is set', () => {
    const a = res('abc', { headers: { 'content-type': 'text/plain' } })
    const b = res('abd', { headers: { 'content-type': 'text/plain' } })
    expect(compareResponses(a, b, kase({ allow: ['/x'] })).map((d) => d.kind)).toEqual(['body'])
  })

  test('allow set, nothing allowed differs, bytes differ: serialization difference is a body diff', () => {
    const diffs = compareResponses(res('{"a":1.0,"t":1}'), res('{"a":1,"t":1}'), kase({ allow: ['/t'] }))
    expect(diffs.map((d) => d.kind)).toEqual(['body'])
  })

  test('allow set: whitespace and unicode-escape differences are body diffs', () => {
    expect(compareResponses(res('{"a":"é"}'), res('{"a":"\\u00e9"}'), kase({ allow: ['/t'] })).map((d) => d.kind)).toEqual(['body'])
    expect(compareResponses(res('{"a":1}'), res('{ "a": 1 }'), kase({ allow: ['/t'] })).map((d) => d.kind)).toEqual(['body'])
  })

  test('allow set: order of integer-like keys (reordered by JSON.parse) is caught by the byte check', () => {
    expect(compareResponses(res('{"2":1,"1":1}'), res('{"1":1,"2":1}'), kase({ allow: ['/t'] })).map((d) => d.kind)).toEqual(['body'])
  })

  test('allow set: an allowed value differing alone still passes', () => {
    expect(compareResponses(res('{"a":1,"t":"x"}'), res('{"a":1,"t":"yy"}'), kase({ allow: ['/t'] }))).toEqual([])
  })
})

describe('normalizeCaptured (R14 placeholders)', () => {
  const lroots = { '/tmp/x/legacy/config': '<CONFIG>', '/tmp/x/legacy/metadata': '<METADATA>' }
  const nroots = { '/tmp/x/next/config': '<CONFIG>', '/tmp/x/next/metadata': '<METADATA>' }

  test('bodies and headers that differ only by each server\'s own roots compare equal', () => {
    const l = res('{"backupPath":"/tmp/x/legacy/metadata/backups","cfg":"/tmp/x/legacy/config"}', { headers: { 'content-type': JSON_CT, 'x-path': '/tmp/x/legacy/config/a' } })
    const n = res('{"backupPath":"/tmp/x/next/metadata/backups","cfg":"/tmp/x/next/config"}', { headers: { 'content-type': JSON_CT, 'x-path': '/tmp/x/next/config/a' } })
    expect(compareResponses(normalizeCaptured(l, lroots), normalizeCaptured(n, nroots), kase())).toEqual([])
  })

  test('a difference elsewhere still fails', () => {
    const l = res('{"backupPath":"/tmp/x/legacy/metadata/backups","n":1}')
    const n = res('{"backupPath":"/tmp/x/next/metadata/backups","n":2}')
    expect(compareResponses(normalizeCaptured(l, lroots), normalizeCaptured(n, nroots), kase()).map((d) => d.kind)).toEqual(['body'])
  })

  test('the longer root is replaced first when one root is a prefix of another', () => {
    const r = { '/t/config': '<CONFIG>', '/t/config/metadata': '<METADATA>' }
    expect(new TextDecoder().decode(normalizeCaptured(res('"/t/config/metadata/x /t/config/y"'), r).body)).toBe('"<METADATA>/x <CONFIG>/y"')
  })

  test('non-text bodies are left untouched', () => {
    const bin = res('/tmp/x/legacy/config', { headers: { 'content-type': 'audio/mpeg' } })
    expect(normalizeCaptured(bin, lroots).body).toEqual(bin.body)
  })
})

describe('allow pointers', () => {
  test('a trailing-slash pointer on an array does not blank element 0', () => {
    // '/items/' addresses the key "" (absent in an array): nothing is allowed, so the element-0 difference is reported.
    expect(diffParsed({ items: [1, 2] }, { items: [9, 2] }, ['/items/'])).toEqual({ path: '/items/0', legacy: 1, next: 9 })
  })

  test('non-index array segments (empty, signed, fractional, padded, "length") allow nothing, in the middle or at the end', () => {
    for (const seg of ['', '-1', '1.5', '01', '1e0', 'length', ' 0']) {
      expect(diffParsed({ items: [{ a: 1 }] }, { items: [{ a: 2 }] }, [`/items/${seg}`, `/items/${seg}/a`])).toEqual({ path: '/items/0/a', legacy: 1, next: 2 })
    }
  })

  test('an empty segment still addresses the key "" of an object', () => {
    expect(diffParsed({ '': 1, b: 1 }, { '': 2, b: 1 }, ['/'])).toBeNull()
  })

  test('valid indexes still work, including multi-digit ones', () => {
    const arr = (n: number) => ({ items: Array.from({ length: 12 }, (_, i) => (i === 10 ? n : 0)) })
    expect(diffParsed(arr(1), arr(2), ['/items/10'])).toBeNull()
  })
})

describe('replaceRoots path boundary', () => {
  const roots = { '/x/config': '<CONFIG>', '/x/metadata': '<METADATA>' }

  test('a root that prefixes a sibling dir name does not clip it', () => {
    expect(replaceRoots('/x/config2/a /x/config-old/b /x/config.bak /x/configs', roots)).toBe('/x/config2/a /x/config-old/b /x/config.bak /x/configs')
  })

  test('replaced at end of string, before "/", and before JSON or shell quotes, whitespace and punctuation', () => {
    expect(replaceRoots('/x/config', roots)).toBe('<CONFIG>')
    expect(replaceRoots('{"p":"/x/config/a","q":"/x/metadata"}', roots)).toBe('{"p":"<CONFIG>/a","q":"<METADATA>"}')
    expect(replaceRoots("open '/x/config' and /x/metadata, /x/config:1 (/x/config)", roots)).toBe("open '<CONFIG>' and <METADATA>, <CONFIG>:1 (<CONFIG>)")
  })

  test('a root also inside a longer name earlier in the text is only replaced where it ends at a boundary', () => {
    expect(replaceRoots('/x/config2 /x/config', roots)).toBe('/x/config2 <CONFIG>')
  })
})

describe('Plan 2 headers and masks', () => {
  const h = (headers: Record<string, string>) => res('{}', { headers: { 'content-type': JSON_CT, ...headers } })
  const text = (body: string, type = 'application/rss+xml; charset=utf-8') => res(body, { headers: { 'content-type': type } })

  test.each(['content-range', 'last-modified', 'accept-ranges', 'content-length', 'x-accel-redirect'])('a %s difference is a header diff', (name) => {
    expect(compareResponses(h({ [name]: 'a' }), h({ [name]: 'b' }), kase())).toEqual([{ kind: 'header', path: name, legacy: 'a', next: 'b' }])
  })

  test('a missing accept-ranges on one side is a diff; equal values are not', () => {
    expect(compareResponses(h({ 'accept-ranges': 'bytes' }), h({}), kase()).map((d) => d.path)).toEqual(['accept-ranges'])
    expect(compareResponses(h({ 'accept-ranges': 'bytes' }), h({ 'accept-ranges': 'bytes' }), kase())).toEqual([])
  })

  test('etag stays presence-only', () => {
    expect(compareResponses(h({ etag: 'W/"a"' }), h({ etag: 'W/"b"' }), kase())).toEqual([])
    expect(compareResponses(h({ etag: 'W/"a"' }), h({}), kase()).map((d) => d.path)).toEqual(['etag'])
  })

  test('headerMasks hides the masked part of a header on both sides only', () => {
    const c = kase({ headerMasks: { location: 'state=[^&]+' } })
    expect(compareResponses(h({ location: '/cb?state=abc&x=1' }), h({ location: '/cb?state=def&x=1' }), c)).toEqual([])
    expect(compareResponses(h({ location: '/cb?state=abc&x=1' }), h({ location: '/cb?state=def&x=2' }), c).map((d) => d.path)).toEqual(['location'])
    // the mask is per header: another header is still compared as is
    expect(compareResponses(h({ location: '/a?state=1', vary: 'a' }), h({ location: '/a?state=2', vary: 'b' }), c).map((d) => d.path)).toEqual(['vary'])
  })

  test('headerMasks names are case-insensitive', () => {
    expect(compareResponses(h({ location: '/cb?state=abc' }), h({ location: '/cb?state=def' }), kase({ headerMasks: { Location: 'state=[^&]+' } }))).toEqual([])
  })

  test('bodyMasks hides the masked part of a non-JSON text body; a difference elsewhere is still a diff', () => {
    const c = kase({ bodyMasks: ['<lastBuildDate>[^<]*</lastBuildDate>'] })
    const xml = (date: string, title = 't') => text(`<rss><title>${title}</title><lastBuildDate>${date}</lastBuildDate></rss>`)
    expect(compareResponses(xml('Mon'), xml('Tue'), c)).toEqual([])
    expect(compareResponses(xml('Mon'), xml('Tue', 'other'), c).map((d) => d.kind)).toEqual(['body'])
  })

  test('bodyMasks does not touch a JSON body', () => {
    expect(compareResponses(res('{"a":"x1"}'), res('{"a":"x2"}'), kase({ bodyMasks: ['x\\d'] })).map((d) => d.kind)).toEqual(['body'])
  })

  test('an oidc_session cookie on one side only is not a diff, a refresh_token still is', () => {
    expect(compareResponses(h({ 'set-cookie': 'oidc_session=abc; Path=/; HttpOnly' }), h({}), kase())).toEqual([])
    expect(compareResponses(h({ 'set-cookie': 'refresh_token=a; Path=/' }), h({}), kase()).map((d) => d.path)).toEqual(['set-cookie'])
  })
})

describe('normalizeCaptured and Content-Length', () => {
  const roots = { '/tmp/legacy/metadata': '<METADATA>' }
  test('a Content-Length that matched the body follows the placeholder substitution', () => {
    const body = '{"p":"/tmp/legacy/metadata/backups"}'
    const out = normalizeCaptured(res(body, { headers: { 'content-type': JSON_CT, 'content-length': String(enc(body).length) } }), roots)
    expect(out.headers['content-length']).toBe(String(out.body.length))
    expect(new TextDecoder().decode(out.body)).toBe('{"p":"<METADATA>/backups"}')
  })

  test('a Content-Length that is not the body length (HEAD) is left as sent', () => {
    expect(normalizeCaptured(res('', { headers: { 'content-type': JSON_CT, 'content-length': '16' } }), roots).headers['content-length']).toBe('16')
  })
})

describe('review fixes', () => {
  test('a headerMasks name that is not compared by value is an error', () => {
    for (const name of ['set-cookie', 'etag', 'ratelimit-reset', 'x-nope']) {
      expect(() => compareResponses(res('{}'), res('{}'), kase({ headerMasks: { [name]: 'a' } }))).toThrow(`headerMasks "${name}" is not a header compared by value`)
    }
    expect(() => compareResponses(res('{}'), res('{}'), kase({ headerMasks: { 'Access-Control-Allow-Origin': 'a' } }))).not.toThrow()
  })

  test('one text predicate: application/rss+xml gets <ORIGIN>/<MEDIA> substitution and bodyMasks', () => {
    const roots = { 'http://127.0.0.1:41234': '<ORIGIN>' }
    const out = normalizeCaptured({ status: 200, headers: { 'content-type': 'application/rss+xml' }, body: enc('<link>http://127.0.0.1:41234/feed</link>') }, roots)
    expect(new TextDecoder().decode(out.body)).toBe('<link><ORIGIN>/feed</link>')
  })

  test('bodyMasks applies to an application/rss+xml body (and still reports a real difference)', () => {
    const xml = (date: string, title = 't') => res(`<rss><title>${title}</title><d>${date}</d></rss>`, { headers: { 'content-type': 'application/rss+xml' } })
    const c = kase({ bodyMasks: ['<d>[^<]*</d>'] })
    expect(compareResponses(xml('a'), xml('b'), c)).toEqual([])
    expect(compareResponses(xml('a'), xml('b', 'other'), c).map((d) => d.kind)).toEqual(['body'])
  })

  test.each([
    ['application/xml', true],
    ['application/atom+xml; charset=utf-8', true],
    ['text/xml', true],
    ['image/svg+xml', false],
    ['application/octet-stream', false],
    ['application/xmlx', false]
  ])('%s is text for substitution: %p', (type, text) => {
    const out = normalizeCaptured({ status: 200, headers: { 'content-type': type }, body: enc('http://127.0.0.1:1') }, { 'http://127.0.0.1:1': '<ORIGIN>' })
    expect(new TextDecoder().decode(out.body)).toBe(text ? '<ORIGIN>' : 'http://127.0.0.1:1')
  })
})
