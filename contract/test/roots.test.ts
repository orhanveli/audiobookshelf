import { describe, expect, test } from 'bun:test'
import { replacePathRoots } from '../src/roots'

const roots = { '/x/config': '/new/c', '/x/metadata': '/new/m' }

describe('replacePathRoots', () => {
  test('left boundary: a root glued to a name or preceded by "/" is another path', () => {
    expect(replacePathRoots('/y/x/config abc/x/config é/x/config _/x/config -/x/config', roots)).toBe('/y/x/config abc/x/config é/x/config _/x/config -/x/config')
    expect(replacePathRoots('("/x/config") [/x/config] ,/x/config =/x/config', roots)).toBe('("/new/c") [/new/c] ,/new/c =/new/c')
  })

  test('right boundary is Unicode-aware: a non-ASCII letter or digit continues the name', () => {
    expect(replacePathRoots('/x/configé /x/config٣ /x/config日本 /x/config', roots)).toBe('/x/configé /x/config٣ /x/config日本 /new/c')
  })

  test('JSON-escaped slashes are rewritten, with the replacement escaped the same way', () => {
    expect(replacePathRoots('{"p":"\\/x\\/config\\/a","q":"\\/x\\/metadata"}', roots)).toBe('{"p":"\\/new\\/c\\/a","q":"\\/new\\/m"}')
    expect(replacePathRoots('"\\/x\\/config2"', roots)).toBe('"\\/x\\/config2"')
    const odd = { '/x/a\\b "c"': '/new' }
    const json = (path: string) => JSON.stringify(path).replace(/\//g, '\\/')
    expect(replacePathRoots(json('/x/a\\b "c"/d'), odd)).toBe(json('/new/d'))
  })

  test('URL-encoded spellings are rewritten: query value, and a path with spaces or non-ASCII', () => {
    expect(replacePathRoots('/api?path=%2Fx%2Fconfig%2Fa&b=1 %2Fx%2Fconfig', roots)).toBe('/api?path=%2Fnew%2Fc%2Fa&b=1 %2Fnew%2Fc')
    const odd = { '/x/my dir/café': '/new/odd dir/é' }
    expect(replacePathRoots('/x/my%20dir/caf%C3%A9/b.mp3 /x/my dir/café/b.mp3', odd)).toBe('/new/odd%20dir/%C3%A9/b.mp3 /new/odd dir/é/b.mp3')
  })

  test('placeholders are written in the same form as the text they replace', () => {
    const ph = { '/t/config': '<CONFIG>' }
    expect(replacePathRoots('/t/config/a \\/t\\/config\\/a %2Ft%2Fconfig%2Fa', ph)).toBe('<CONFIG>/a <CONFIG>\\/a %3CCONFIG%3E%2Fa')
  })

  test('a longer root still wins over a root that prefixes it, in every form', () => {
    const r = { '/t/config': '<C>', '/t/config/metadata': '<M>' }
    expect(replacePathRoots('/t/config/metadata/x \\/t\\/config\\/metadata\\/x', r)).toBe('<M>/x <M>\\/x')
  })

  test('an escaped name continuation is not a boundary: %XX bytes, %2D, \\uXXXX', () => {
    const keep = ['/x/config%C3%A9/a', '/x/config%2Dold', '/x/config%c3%a9', '/x/config%5Fx', '/x/config%31', '/x/config%2e', '%2Fx%2Fconfig%C3%A9', '\\/x\\/configé', '\\/x\\/config\\u00e9', '\\/x\\/config\\u002dold', '\\/x\\/config\\u65e5']
    for (const t of keep) expect(replacePathRoots(t, roots)).toBe(t)
  })

  test('a malformed \\u escape (non-hex digits) is not a name continuation', () => {
    expect(replacePathRoots('\\/x\\/config\\u00zz \\/x\\/config\\u12', roots)).toBe('\\/new\\/c\\u00zz \\/new\\/c\\u12')
  })

  test('an escaped non-name character is still a boundary', () => {
    expect(replacePathRoots('/x/config%2Fa /x/config%20b /x/config%22 /x/config%3Fq /x/config%23h', roots)).toBe('/new/c%2Fa /new/c%20b /new/c%22 /new/c%3Fq /new/c%23h')
    expect(replacePathRoots('\\/x\\/config\\u0022 \\/x\\/config\\u002f', roots)).toBe('\\/new\\/c\\u0022 \\/new\\/c\\u002f')
  })

  test('file:// URLs: the slash that ends the scheme is not a left name', () => {
    expect(replacePathRoots('file:///x/config/a', roots)).toBe('file:///new/c/a')
    expect(replacePathRoots('file://host/x/config', roots)).toBe('file://host/x/config')
    expect(replacePathRoots('http://h/x/config', roots)).toBe('http://h/x/config')
  })

  test('lowercase hex spellings are rewritten', () => {
    const odd = { '/x/café': '/new/é' }
    expect(replacePathRoots('/x/caf%c3%a9/b %2fx%2fcaf%c3%a9', odd)).toBe('/new/%c3%a9/b %2fnew%2f%c3%a9')
    expect(replacePathRoots('/x/caf%C3%A9/b', odd)).toBe('/new/%C3%A9/b')
  })

  test('per-segment encodings that escape & + , : are rewritten', () => {
    const odd = { '/x/my&dir+a,b:c': '/new/p' }
    expect(replacePathRoots('/x/my%26dir%2Ba%2Cb%3Ac/f /x/my&dir+a,b:c/f', odd)).toBe('/new/p/f /new/p/f')
    expect(replacePathRoots('/x/my%26dir%2ba%2cb%3ac/f', odd)).toBe('/new/p/f')
  })
})
