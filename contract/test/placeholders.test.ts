import { describe, expect, test } from 'bun:test'
import { normalizeCaptured } from '../src/compare'
import { rootPlaceholders, type ServerHandle } from '../src/servers'
import type { Captured } from '../src/types'

const enc = (s: string) => new TextEncoder().encode(s)
const dec = (b: Uint8Array) => new TextDecoder().decode(b)
const server = (name: 'legacy' | 'next', port: number): ServerHandle => ({
  name,
  baseUrl: `http://127.0.0.1:${port}/audiobookshelf`,
  configDir: `/t/${name}/config`,
  metadataDir: `/t/${name}/metadata`,
  mediaDir: `/t/${name}/media`,
  logFile: '/l',
  pid: 0
})
const json = (body: string, headers: Record<string, string> = {}): Captured => ({ status: 200, headers: { 'content-type': 'application/json', ...headers }, body: enc(body) })

describe('<ORIGIN>', () => {
  test("the answering server's origin becomes <ORIGIN> in bodies and header values; the other server's port is left alone", () => {
    const s = server('legacy', 41234)
    const out = normalizeCaptured(
      json('{"a":"http://127.0.0.1:41234/x","b":"http://127.0.0.1:41235/x"}', { location: 'http://127.0.0.1:41234/audiobookshelf/login' }),
      rootPlaceholders(s)
    )
    expect(dec(out.body)).toBe('{"a":"<ORIGIN>/x","b":"http://127.0.0.1:41235/x"}')
    expect(out.headers.location).toBe('<ORIGIN>/audiobookshelf/login')
  })

  test('a longer port that starts with the same digits is not touched', () => {
    const out = normalizeCaptured(json('{"a":"http://127.0.0.1:412345/x"}'), rootPlaceholders(server('next', 41234)))
    expect(dec(out.body)).toBe('{"a":"http://127.0.0.1:412345/x"}')
  })
})

describe('<MEDIA>', () => {
  test("a path under the server's own media copy becomes <MEDIA>/…, so two servers with their own copies compare equal", () => {
    const body = (s: ServerHandle) => json(`{"path":"${s.mediaDir}/Book 1/part1.mp3"}`)
    const [a, b] = [server('legacy', 1), server('next', 2)]
    const [na, nb] = [normalizeCaptured(body(a), rootPlaceholders(a)), normalizeCaptured(body(b), rootPlaceholders(b))]
    expect(dec(na.body)).toBe('{"path":"<MEDIA>/Book 1/part1.mp3"}')
    expect(dec(nb.body)).toBe(dec(na.body))
  })

  test('the other server\'s media path is left alone', () => {
    const out = normalizeCaptured(json('{"p":"/t/next/media/x"}'), rootPlaceholders(server('legacy', 1)))
    expect(dec(out.body)).toBe('{"p":"/t/next/media/x"}')
  })
})
