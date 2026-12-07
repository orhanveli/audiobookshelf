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
})
