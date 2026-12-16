import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { capture, compareFiles, runSetup, runGroups, saveCaptures, type Tokens } from '../src/run'
import type { ServerHandle } from '../src/servers'
import type { ContractCase } from '../src/types'

// Echo server: the request as the server saw it, so we can assert what `capture` really sent.
let echo: ReturnType<typeof Bun.serve>
let handle: ServerHandle
beforeAll(() => {
  echo = Bun.serve({
    port: 0,
    // x-seen-method makes the method visible on HEAD too (no body).
    fetch: async (req) => Response.json({ method: req.method, url: req.url, body: await req.text(), headers: [...req.headers.entries()].filter(([k]) => ['authorization', 'origin', 'content-type', 'x-a', 'cookie'].includes(k)) }, { headers: { 'x-seen-method': req.method } })
  })
  handle = { name: 'legacy', baseUrl: `http://127.0.0.1:${echo.port}`, configDir: '/c', metadataDir: '/m', mediaDir: '/media', logFile: '/l', pid: 0 }
})
afterAll(() => echo.stop(true))

const kase = (over: Partial<ContractCase> = {}): ContractCase => ({ name: 't', method: 'GET', path: '/x', as: 'root', ...over })
const sent = async (c: ContractCase) => JSON.parse(new TextDecoder().decode((await capture(handle, { root: 'runner-token', 'refresh:root': 'refresh-1' }, c)).body)) as { method: string; url: string; body: string; headers: [string, string][] }

describe('capture', () => {
  test.each(['OPTIONS', 'HEAD'] as const)('sends %s', async (method) => {
    const res = await capture(handle, {}, kase({ method, as: 'anon' }))
    expect(res.status).toBe(200)
    expect(res.headers['x-seen-method']).toBe(method) // the echo server answers any method, so check what it received
  })

  test('OPTIONS reaches the server with its method and Origin header', async () => {
    const r = await sent(kase({ method: 'OPTIONS', as: 'anon', headers: { Origin: 'capacitor://localhost' } }))
    expect(r.method).toBe('OPTIONS')
    expect(Object.fromEntries(r.headers)).toEqual({ origin: 'capacitor://localhost' })
  })

  test('the runner adds a Bearer token for a logged-in actor and none for anon', async () => {
    expect(Object.fromEntries((await sent(kase())).headers)).toEqual({ authorization: 'Bearer runner-token' })
    expect((await sent(kase({ as: 'anon' }))).headers).toEqual([])
  })

  test('a case Authorization in any casing wins over the runner token and is sent once', async () => {
    for (const name of ['Authorization', 'AUTHORIZATION', 'authorization']) {
      const r = await sent(kase({ headers: { [name]: 'Bearer from-case' } }))
      expect(r.headers.filter(([k]) => k === 'authorization')).toEqual([['authorization', 'Bearer from-case']])
    }
  })

  test('a case Authorization is kept for anon too, and other header names are case-insensitive', async () => {
    const r = await sent(kase({ method: 'POST', as: 'anon', headers: { Authorization: 'Basic x', 'X-A': '1' }, body: { a: 1 } }))
    expect(Object.fromEntries(r.headers)).toEqual({ authorization: 'Basic x', 'x-a': '1', 'content-type': 'application/json' })
  })
})

describe('token placeholders', () => {
  test('{{accessToken}} and {{refreshToken}} are filled in path, headers and body from the actor\'s tokens', async () => {
    const r = await sent(kase({ method: 'POST', path: '/p?token={{accessToken}}', headers: { cookie: 'refresh_token={{refreshToken}}' }, body: { t: '{{refreshToken}}', a: '{{accessToken}}' } }))
    expect(r.url).toEndWith('/p?token=runner-token')
    expect(Object.fromEntries(r.headers).cookie).toBe('refresh_token=refresh-1')
    expect(JSON.parse(r.body)).toEqual({ t: 'refresh-1', a: 'runner-token' })
  })

  test("{{media}} is this server's own media root, in the path and the body", async () => {
    const r = await sent(kase({ method: 'PATCH', path: '/p?m={{media}}', body: { cover: '{{media}}/books/a/cover.jpg' } }))
    // The echoed request is normalized like any response: the real root sent comes back as <MEDIA>
    expect(r.url).toEndWith('/p?m=<MEDIA>')
    expect(JSON.parse(r.body)).toEqual({ cover: '<MEDIA>/books/a/cover.jpg' })
  })

  test('a placeholder without a token for the actor is an error, not an empty string', async () => {
    await expect(capture(handle, {}, kase({ as: 'anon', headers: { 'x-a': '{{refreshToken}}' } }))).rejects.toThrow('no refreshToken for actor anon')
    await expect(capture(handle, { root: 'runner-token' }, kase({ headers: { 'x-a': '{{refreshToken}}' } }))).rejects.toThrow('no refreshToken for actor root')
  })
})

describe('multipart bodies', () => {
  test('fields (with placeholders) and files go out as multipart/form-data with fetch\'s boundary', async () => {
    const r = await sent(kase({ method: 'POST', multipart: { fields: { library: 'lib-1', t: '{{accessToken}}', twice: ['a', '{{accessToken}}'] }, files: [{ field: '0', filename: 'a.mp3', content: 'AAA' }, { field: '1', filename: 'b.mp3', content: 'BBB' }] } }))
    const type = Object.fromEntries(r.headers)['content-type']!
    expect(type).toStartWith('multipart/form-data; boundary=')
    const form = await new Response(r.body, { headers: { 'content-type': type } }).formData()
    expect(form.get('library')).toBe('lib-1')
    expect(form.get('t')).toBe('runner-token')
    expect(form.getAll('twice')).toEqual(['a', 'runner-token'])
    expect([(form.get('0') as File).name, await (form.get('0') as File).text()]).toEqual(['a.mp3', 'AAA'])
    expect([(form.get('1') as File).name, await (form.get('1') as File).text()]).toEqual(['b.mp3', 'BBB'])
  })
})

describe('actors without fixture credentials', () => {
  test('a case whose actor has no token is a harness error, never sent anonymously', async () => {
    let hit = false
    const server = Bun.serve({ port: 0, fetch: () => ((hit = true), new Response('ok')) })
    try {
      const h: ServerHandle = { ...handle, baseUrl: `http://127.0.0.1:${server.port}` }
      const fakeTokens = { root: 'runner-token' } // no `tagged` entry: S2 adds the user
      await expect(capture(h, fakeTokens, kase({ as: 'tagged' }))).rejects.toThrow('no fixture credentials for actor "tagged"')
      expect(hit).toBe(false)
      expect((await capture(h, { ...fakeTokens, tagged: 'tag-token' }, kase({ as: 'tagged' }))).status).toBe(200)
    } finally {
      server.stop(true)
    }
  })
})

describe('credential check order', () => {
  test('an actor without a token reports the missing credentials even when the case uses {{accessToken}}', async () => {
    await expect(capture(handle, {}, kase({ as: 'tagged', path: '/p?t={{accessToken}}' }))).rejects.toThrow('no fixture credentials for actor "tagged"')
  })
})

describe('{{stubOrigin}}', () => {
  test('is filled in path, headers and body, and is an error when no stub runs', async () => {
    const r = JSON.parse(new TextDecoder().decode((await capture(handle, {}, kase({ as: 'anon', method: 'POST', path: '/p?u={{stubOrigin}}/f', headers: { 'x-a': '{{stubOrigin}}' }, body: { u: '{{stubOrigin}}/b' } }), 'http://127.0.0.1:9')).body))
    expect(r.url).toEndWith('/p?u=http://127.0.0.1:9/f')
    expect(Object.fromEntries(r.headers)['x-a']).toBe('http://127.0.0.1:9')
    expect(JSON.parse(r.body)).toEqual({ u: 'http://127.0.0.1:9/b' })
    await expect(capture(handle, {}, kase({ as: 'anon', path: '/p?u={{stubOrigin}}' }))).rejects.toThrow('no stub server')
  })

  test('runSetup fills it too', async () => {
    const seen: string[] = []
    const server = Bun.serve({ port: 0, fetch: async (req) => (seen.push(await req.text()), new Response('ok')) })
    try {
      const h: ServerHandle = { ...handle, baseUrl: `http://127.0.0.1:${server.port}` }
      await runSetup(h, { admin: 't' }, 'c', [{ method: 'PATCH', path: '/a', as: 'admin', body: { u: '{{stubOrigin}}/x' } }], 'http://127.0.0.1:7')
      expect(seen).toEqual(['{"u":"http://127.0.0.1:7/x"}'])
    } finally {
      server.stop(true)
    }
  })
})

describe('{{setup.<n>.<key>…}}', () => {
  test('is filled from the JSON this server answered to setup request n, in path, headers and body', async () => {
    const bodies = [{ provider: { id: 'p-1', list: ['a', 7] } }, { quote: 'say "hi"' }]
    const c = kase({ method: 'POST', path: '/s?provider=custom-{{setup.0.provider.id}}&n={{setup.0.provider.list.1}}', headers: { 'x-a': '{{setup.0.provider.list.0}}' }, body: { q: '{{setup.1.quote}}' } })
    const r = JSON.parse(new TextDecoder().decode((await capture(handle, { root: 't' }, c, undefined, bodies)).body))
    expect(r.url).toEndWith('/s?provider=custom-p-1&n=7')
    expect(Object.fromEntries(r.headers)['x-a']).toBe('a')
    // Inside the body the value is escaped as a JSON string, so quotes survive
    expect(JSON.parse(r.body)).toEqual({ q: 'say "hi"' })
  })

  test('a missing setup request, a missing key or a non-scalar value is a harness error', async () => {
    const bodies = [{ provider: { id: 'p-1' } }]
    await expect(capture(handle, { root: 't' }, kase({ path: '/{{setup.1.id}}' }), undefined, bodies)).rejects.toThrow('{{setup.1.id}} but setup request 1 has not run')
    await expect(capture(handle, { root: 't' }, kase({ path: '/{{setup.0.provider.nope}}' }), undefined, bodies)).rejects.toThrow('is not a string or number in the setup response')
    await expect(capture(handle, { root: 't' }, kase({ path: '/{{setup.0.provider}}' }), undefined, bodies)).rejects.toThrow('is not a string or number in the setup response')
    await expect(capture(handle, { root: 't' }, kase({ path: '/{{setup.0.constructor}}' }), undefined, bodies)).rejects.toThrow('is not a string or number')
    // Placeholders outside the grammar fail too, in the path and the body
    await expect(capture(handle, { root: 't' }, kase({ path: '/{{setup.0}}' }), undefined, bodies)).rejects.toThrow('{{setup.0}} is not {{setup.<n>.<key>…}}')
    await expect(capture(handle, { root: 't' }, kase({ path: '/a', body: { id: '{{setup.x.id}}' } }), undefined, bodies)).rejects.toThrow('{{setup.x.id}} is not {{setup.<n>.<key>…}}')
  })

  test('a substituted value that looks like a placeholder does not fail the run', async () => {
    const bodies = [{ v: '{{setup.0}}' }]
    const r = JSON.parse(new TextDecoder().decode((await capture(handle, { root: 't' }, kase({ path: '/s?v={{setup.0.v}}' }), undefined, bodies)).body))
    expect(decodeURIComponent(r.url)).toEndWith('/s?v={{setup.0}}')
  })

  test('runSetup answers each JSON body (undefined for non-JSON), and a later request can use an earlier one', async () => {
    const seen: string[] = []
    const server = Bun.serve({
      port: 0,
      fetch: (req) => {
        seen.push(new URL(req.url).pathname)
        return seen.length === 1 ? Response.json({ provider: { id: 'abc' } }) : new Response('OK')
      }
    })
    try {
      const h: ServerHandle = { ...handle, baseUrl: `http://127.0.0.1:${server.port}` }
      const bodies = await runSetup(h, { admin: 't' }, 'c', [
        { method: 'POST', path: '/create', as: 'admin' },
        { method: 'DELETE', path: '/item/{{setup.0.provider.id}}', as: 'admin' }
      ])
      expect(seen).toEqual(['/create', '/item/abc'])
      expect(bodies).toEqual([{ provider: { id: 'abc' } }, undefined])
    } finally {
      server.stop(true)
    }
  })
})

describe('runGroups (which cases share a server pair)', () => {
  const names = (groups: { cases: { name: string }[] }[]) => groups.map((g) => g.cases.map((c) => c.name))

  test('read-only cases share one pair in file order; mutating, env and setup cases each get a fresh pair', () => {
    const groups = runGroups([
      kase({ name: 'a' }),
      kase({ name: 'm', mutates: true }),
      kase({ name: 'b' }),
      kase({ name: 'e', env: { ALLOW_CORS: '1' } }),
      kase({ name: 's', setup: [{ method: 'PATCH', path: '/x', as: 'root' }] })
    ])
    expect(names(groups)).toEqual([['a', 'b'], ['m'], ['e'], ['s']])
  })

  test('an empty setup list does not force a fresh pair', () => {
    expect(names(runGroups([kase({ name: 'a' }), kase({ name: 'b', setup: [] })]))).toEqual([['a', 'b']])
  })

  test('a group carries its env, and the actors of the cases and of their setup requests', () => {
    const [group] = runGroups([kase({ name: 'e', as: 'anon', env: { ALLOW_IFRAME: '1' }, setup: [{ method: 'PATCH', path: '/x', as: 'admin' }] })])
    expect(group!.env).toEqual({ ALLOW_IFRAME: '1' })
    expect([...group!.actors].sort()).toEqual(['admin', 'anon'])
  })
})

describe('runSetup', () => {
  test('sends every request to the server, in order, with the actor token', async () => {
    const calls: string[] = []
    const server = Bun.serve({ port: 0, fetch: async (req) => (calls.push(`${req.method} ${new URL(req.url).pathname} ${req.headers.get('authorization')} ${await req.text()}`), new Response('ok')) })
    try {
      const h: ServerHandle = { ...handle, baseUrl: `http://127.0.0.1:${server.port}` }
      await runSetup(h, { admin: 'tok' }, 'case x', [
        { method: 'PATCH', path: '/api/a', as: 'admin', body: { k: 1 } },
        { method: 'POST', path: '/b', as: 'anon' }
      ])
      expect(calls).toEqual(['PATCH /api/a Bearer tok {"k":1}', 'POST /b null '])
    } finally {
      server.stop(true)
    }
  })

  test('a setup request that fails (status >= 400) is an error naming the case and the request', async () => {
    const server = Bun.serve({ port: 0, fetch: () => new Response('nope', { status: 403 }) })
    try {
      const h: ServerHandle = { ...handle, baseUrl: `http://127.0.0.1:${server.port}` }
      await expect(runSetup(h, { admin: 'tok' }, 'case x', [{ method: 'PATCH', path: '/api/a', as: 'admin' }])).rejects.toThrow('case x: setup PATCH /api/a as admin answered 403 on legacy')
    } finally {
      server.stop(true)
    }
  })

  test('a JSON setup answer with an empty or invalid body is an error naming the case and the request', async () => {
    for (const body of ['', '{nope']) {
      const server = Bun.serve({ port: 0, fetch: () => new Response(body, { headers: { 'content-type': 'application/json' } }) })
      try {
        const h: ServerHandle = { ...handle, baseUrl: `http://127.0.0.1:${server.port}` }
        await expect(runSetup(h, { admin: 'tok' }, 'case x', [{ method: 'POST', path: '/api/a', as: 'admin' }])).rejects.toThrow('case x: setup POST /api/a answered non-JSON on legacy')
      } finally {
        server.stop(true)
      }
    }
  })
})

describe('compareFiles (`files` after a mutating case)', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'abs-files-test-'))
  afterAll(() => rmSync(root, { recursive: true, force: true }))
  const side = (name: 'legacy' | 'next', files: Record<string, string>): ServerHandle => {
    const dir = path.join(root, name)
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
      writeFileSync(path.join(dir, rel), text)
    }
    return { ...handle, name, mediaDir: path.join(dir, 'media'), metadataDir: path.join(dir, 'metadata') }
  }
  const c = (files: string[]) => kase({ name: 'f', mutates: true, files })

  test('equal files, and a file missing on both sides, are no diff', () => {
    const [a, b] = [side('legacy', { 'media/a.txt': 'same', 'metadata/m.json': '{}' }), side('next', { 'media/a.txt': 'same', 'metadata/m.json': '{}' })]
    expect(compareFiles(a, b, c(['<MEDIA>/a.txt', '<METADATA>/m.json', '<MEDIA>/gone.txt']))).toEqual([])
  })

  test('existence is compared first, then bytes', () => {
    const [a, b] = [side('legacy', { 'media/a.txt': 'one', 'media/only.txt': 'x' }), side('next', { 'media/a.txt': 'two' })]
    expect(compareFiles(a, b, c(['<MEDIA>/only.txt']))).toEqual([{ kind: 'file', path: '<MEDIA>/only.txt', legacy: 'exists', next: 'missing' }])
    expect(compareFiles(a, b, c(['<MEDIA>/a.txt'])).map((d) => d.kind)).toEqual(['file'])
  })

  test('an entry outside <MEDIA>/ and <METADATA>/ or one that climbs out is a harness error', () => {
    const [a, b] = [side('legacy', {}), side('next', {})]
    expect(() => compareFiles(a, b, c(['/etc/passwd']))).toThrow('must start with <MEDIA>/ or <METADATA>/')
    expect(() => compareFiles(a, b, c(['<MEDIA>/../metadata/m.json']))).toThrow('leaves MEDIA')
  })
})

describe('capture (values from a response for later cases)', () => {
  const res = (body: unknown) => ({ status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(body)) })

  test('stores each pointer\'s value as var:<name> in this server\'s tokens; {{var:<name>}} fills path, headers and body', async () => {
    const tokens: Tokens = { root: 'runner-token' }
    saveCaptures(tokens, kase({ capture: { sid: '/id', track: '/audioTracks/0/index' } }), res({ id: 'abc', audioTracks: [{ index: 1 }] }))
    expect(tokens).toEqual({ root: 'runner-token', 'var:sid': 'abc', 'var:track': '1' })
    const r = JSON.parse(new TextDecoder().decode((await capture(handle, tokens, kase({ method: 'POST', path: '/s/{{var:sid}}/t/{{var:track}}', headers: { 'x-a': '{{var:sid}}' }, body: { id: '{{var:sid}}' } }))).body))
    expect(r.url).toEndWith('/s/abc/t/1')
    expect(Object.fromEntries(r.headers)['x-a']).toBe('abc')
    expect(JSON.parse(r.body)).toEqual({ id: 'abc' })
  })

  test('a pointer the response does not have, or a body that is not JSON, is a broken case', () => {
    expect(() => saveCaptures({}, kase({ capture: { sid: '/nope' } }), res({ id: 'abc' }))).toThrow('case "t": capture sid: /nope not in the response')
    expect(() => saveCaptures({}, kase({ capture: { sid: '/id' } }), { status: 200, headers: {}, body: new TextEncoder().encode('OK') })).toThrow('case "t": capture needs a JSON body')
  })

  test('an unknown {{var:<name>}} is a broken case', async () => {
    await expect(capture(handle, { root: 'runner-token' }, kase({ path: '/s/{{var:sid}}' }))).rejects.toThrow('case "t": no captured var:sid')
  })
})
