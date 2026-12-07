import { describe, expect, test } from 'bun:test'
import { compareResponses, normalizeCaptured } from '../src/compare'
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
