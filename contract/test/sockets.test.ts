import { Database } from 'bun:sqlite'
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server as HttpServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Server as IOServer } from 'socket.io'
import { loadCaseFiles } from '../cases/index'
import { capture, compareDb, needsStub, runGroups, runSocketPair, selectCases, selectShard, type Tokens } from '../src/run'
import type { ServerHandle } from '../src/servers'
import { compareTranscripts, runSocketCase, type SocketTranscript } from '../src/sockets'
import type { AnyCase, ContractCase, SocketCase } from '../src/types'

const dir = mkdtempSync(path.join(tmpdir(), 'abs-sockets-test-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/**
 * A tiny Socket.IO server at `/audiobookshelf/socket.io` (the 'base' mount): `auth` answers `init` with the token and a URL on
 * its own origin, `echo` sends its args back, `say` sends a, b, a; HTTP `POST /audiobookshelf/setup` answers `{ id: 'S1' }`,
 * any other request is broadcast to every socket as `hit` with its path.
 */
let http: HttpServer
let io: IOServer
let server: ServerHandle
let disconnects = 0
beforeEach(async () => {
  disconnects = 0
  http = createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/audiobookshelf/setup') {
      res.setHeader('content-type', 'application/json')
      return res.end(JSON.stringify({ id: 'S1' }))
    }
    io.emit('hit', req.url)
    res.end('ok')
  })
  io = new IOServer(http, { path: '/audiobookshelf/socket.io/' })
  io.on('connection', (socket) => {
    socket.on('auth', (token) => socket.emit('init', { token, cover: `${origin()}/cover.jpg` }))
    socket.on('echo', (...args) => socket.emit('echo', ...args))
    socket.on('say', () => {
      socket.emit('a', 1)
      socket.emit('b', { x: 2 })
      socket.emit('a', 3, 'z')
    })
    socket.on('disconnect', () => disconnects++)
  })
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  server = { name: 'next', baseUrl: `${origin()}/audiobookshelf`, configDir: '/c', metadataDir: '/m', mediaDir: '/media', logFile: '/l', pid: 0 }
})
afterEach(async () => {
  await new Promise<void>((resolve) => io.close(() => resolve()))
})
const origin = () => `http://127.0.0.1:${(http.address() as { port: number }).port}`
const tokens: Tokens = { user: 'tok-user', 'refresh:user': 'ref-user', admin: 'tok-admin' }
const sock = (over: Partial<SocketCase> = {}): SocketCase => ({ name: 'sockets: t', clients: { c: { as: 'user' } }, steps: [{ connect: 'c' }, { client: 'c', waitFor: 'init' }], settleMs: 50, ...over })

describe('discovery', () => {
  test('loads sockets/*.ts sorted, excluding index.ts', async () => {
    const d = mkdtempSync(path.join(dir, 'disc-'))
    const caseOf = (name: string) => `{ name: '${name}', clients: {}, steps: [] }`
    writeFileSync(path.join(d, 'b.ts'), `export const socketCases = [${caseOf('sockets: b1')}, ${caseOf('sockets: b2')}]`)
    writeFileSync(path.join(d, 'a.ts'), `export const socketCases = [${caseOf('sockets: a1')}]`)
    writeFileSync(path.join(d, 'index.ts'), `throw new Error('index.ts must not be loaded')`)
    expect((await loadCaseFiles<SocketCase>(d, 'socketCases')).map((c) => c.name)).toEqual(['sockets: a1', 'sockets: b1', 'sockets: b2'])
    writeFileSync(path.join(d, 'c.ts'), `export const cases = []`)
    await expect(loadCaseFiles(d, 'socketCases')).rejects.toThrow('c.ts must export `socketCases`')
  })
})

describe('runSocketCase', () => {
  test('a transcript records events per client in arrival order with their args', async () => {
    const t = await runSocketCase(
      server,
      tokens,
      sock({
        clients: { c: { as: 'user', transport: 'websocket' }, d: { as: 'admin', transport: 'polling' } },
        steps: [{ connect: 'c' }, { connect: 'd' }, { client: 'c', waitFor: 'init' }, { client: 'd', waitFor: 'init' }, { client: 'c', emit: 'say' }, { client: 'c', waitFor: 'a' }, { client: 'c', waitFor: 'a' }]
      })
    )
    expect(t.c).toEqual([
      { event: 'init', args: [{ token: 'tok-user', cover: '<ORIGIN>/cover.jpg' }] },
      { event: 'a', args: [1] },
      { event: 'b', args: [{ x: 2 }] },
      { event: 'a', args: [3, 'z'] }
    ])
    expect(t.d).toEqual([{ event: 'init', args: [{ token: 'tok-admin', cover: '<ORIGIN>/cover.jpg' }] }])
  })

  test('record limits the events kept', async () => {
    const t = await runSocketCase(server, tokens, sock({ record: { c: ['a'] }, steps: [{ connect: 'c' }, { client: 'c', waitFor: 'init' }, { client: 'c', emit: 'say' }, { client: 'c', waitFor: 'b' }] }))
    expect(t.c).toEqual([
      { event: 'a', args: [1] },
      { event: 'a', args: [3, 'z'] }
    ])
  })

  test('anon connects without sending auth', async () => {
    const t = await runSocketCase(server, tokens, sock({ clients: { c: { as: 'anon' } }, steps: [{ connect: 'c' }, { client: 'c', emit: 'echo', args: ['x'] }, { client: 'c', waitFor: 'echo' }] }))
    expect(t.c).toEqual([{ event: 'echo', args: ['x'] }])
  })

  test('the root mount connects at /socket.io/', async () => {
    const root = new IOServer(http, { path: '/socket.io/' })
    root.on('connection', (s) => s.on('auth', () => s.emit('init', 'root mount')))
    const t = await runSocketCase(server, tokens, sock({ clients: { c: { as: 'user', mount: 'root' } } }))
    expect(t.c).toEqual([{ event: 'init', args: ['root mount'] }])
  })

  test('waitFor that times out on the new server is a socket diff; on legacy it is a harness error', async () => {
    const c = sock({ steps: [{ connect: 'c' }, { client: 'c', waitFor: 'init' }, { client: 'c', waitFor: 'never', timeoutMs: 100 }] })
    const next = await runSocketCase(server, tokens, c)
    const diffs = compareTranscripts({ c: [...next.c!.slice(0, 1), { event: 'never', args: [] }] }, next, c)
    expect(diffs).toHaveLength(1)
    expect(diffs[0]).toMatchObject({ kind: 'socket', path: '/c', next: 'no "never" within 100 ms' })
    await expect(runSocketCase({ ...server, name: 'legacy' }, tokens, c)).rejects.toThrow('sockets: t: legacy: client c got no "never" within 100 ms')
  })

  test("placeholders: {{accessToken}} in emit args and authToken become the actor's token on that server; <ORIGIN> normalised in payloads", async () => {
    const t = await runSocketCase(
      server,
      tokens,
      sock({
        clients: { c: { as: 'user', authToken: '{{refreshToken}}' } },
        steps: [{ connect: 'c' }, { client: 'c', waitFor: 'init' }, { client: 'c', emit: 'echo', args: [{ t: '{{accessToken}}', u: `${origin()}/x` }] }, { client: 'c', waitFor: 'echo' }]
      })
    )
    expect(t.c).toEqual([
      { event: 'init', args: [{ token: 'ref-user', cover: '<ORIGIN>/cover.jpg' }] },
      { event: 'echo', args: [{ t: 'tok-user', u: '<ORIGIN>/x' }] }
    ])
  })

  test("{{setup.0.id}} in a socket http step's path and in emit args becomes the setup response's id on that server", async () => {
    const t = await runSocketCase(
      server,
      tokens,
      sock({
        setup: [{ method: 'POST', path: '/setup', as: 'user' }],
        steps: [{ connect: 'c' }, { client: 'c', waitFor: 'init' }, { http: { method: 'GET', path: '/hit/{{setup.0.id}}', as: 'user' } }, { client: 'c', waitFor: 'hit' }, { client: 'c', emit: 'echo', args: ['{{setup.0.id}}'] }, { client: 'c', waitFor: 'echo' }],
        record: { c: ['hit', 'echo'] }
      })
    )
    expect(t.c).toEqual([
      { event: 'hit', args: ['/audiobookshelf/hit/S1'] },
      { event: 'echo', args: ['S1'] }
    ])
  })

  test('runSocketPair: a legacy harness error is thrown only after the other side finished and disconnected', async () => {
    const c = sock({ steps: [{ connect: 'c' }, { client: 'c', waitFor: 'init' }, { client: 'c', waitFor: 'never', timeoutMs: 50 }, { sleep: 300 }] })
    await expect(runSocketPair({ ...server, name: 'legacy' }, server, tokens, tokens, c)).rejects.toThrow('legacy: client c got no "never"')
    expect(disconnects).toBe(2)
    expect(io.engine.clientsCount).toBe(0)
  })

  test('every client is disconnected after the case', async () => {
    await runSocketCase(server, tokens, sock({ clients: { c: { as: 'user' }, d: { as: 'admin' } }, steps: [{ connect: 'c' }, { connect: 'd' }, { client: 'd', waitFor: 'init' }] }))
    expect(disconnects).toBe(2)
    expect(io.engine.clientsCount).toBe(0)
  })

  test('disconnect and sleep steps; a reconnected client keeps one transcript', async () => {
    const t = await runSocketCase(server, tokens, sock({ steps: [{ connect: 'c' }, { client: 'c', waitFor: 'init' }, { disconnect: 'c' }, { sleep: 20 }, { connect: 'c' }, { client: 'c', waitFor: 'init' }] }))
    expect(t.c!.map((e) => e.event)).toEqual(['init', 'init'])
    expect(disconnects).toBe(2)
  })
})

describe('compareTranscripts', () => {
  const base: SocketTranscript = { c: [{ event: 'init', args: [{ id: 'u1', lastSeen: 1 }] }] }
  test('equal transcripts: no diff', () => {
    expect(compareTranscripts(base, structuredClone(base), sock())).toEqual([])
  })
  test('a different payload value is a socket diff at /<client>/<i>/args/<n>/...', () => {
    const next: SocketTranscript = { c: [{ event: 'init', args: [{ id: 'u1', lastSeen: 2 }] }] }
    expect(compareTranscripts(base, next, sock())).toEqual([{ kind: 'socket', path: '/c/0/args/0/lastSeen', legacy: 1, next: 2 }])
  })
  test('allow masks that pointer', () => {
    const next: SocketTranscript = { c: [{ event: 'init', args: [{ id: 'u1', lastSeen: 2 }] }] }
    expect(compareTranscripts(base, next, sock({ allow: ['/c/0/args/0/lastSeen'] }))).toEqual([])
  })
  test('an extra event is a diff', () => {
    const next: SocketTranscript = { c: [...base.c!, { event: 'pong', args: [] }] }
    expect(compareTranscripts(base, next, sock())).toMatchObject([{ kind: 'socket', path: '/c' }])
  })
  test('each client is compared on its own', () => {
    const l: SocketTranscript = { a: [{ event: 'x', args: [1] }], b: [{ event: 'y', args: [1] }] }
    const n: SocketTranscript = { a: [{ event: 'x', args: [2] }], b: [{ event: 'y', args: [2] }] }
    expect(compareTranscripts(l, n, sock()).map((d) => d.path)).toEqual(['/a/0/args/0', '/b/0/args/0'])
  })
})

describe('dbMasks', () => {
  const dbPair = (legacyJson: string, nextJson: string): [ServerHandle, ServerHandle] =>
    (['legacy', 'next'] as const).map((name, i) => {
      const configDir = mkdtempSync(path.join(dir, `db-${name}-`))
      const db = new Database(path.join(configDir, 'absdatabase.sqlite'))
      db.run('CREATE TABLE libraryItems (id TEXT, libraryFiles TEXT, size INTEGER)')
      db.run('INSERT INTO libraryItems VALUES (?, ?, ?)', ['li1', i === 0 ? legacyJson : nextJson, 5])
      db.close()
      return { ...server, name, configDir }
    }) as [ServerHandle, ServerHandle]
  const masks = { libraryItems: ['"ino":"\\d+"'] } // inodes differ between the two servers' media copies
  const http = (over: Partial<ContractCase>): ContractCase => ({ name: 'h', method: 'GET', path: '/x', as: 'root', mutates: true, dbTables: ['libraryItems'], ...over })
  test.each([
    ['HTTP', http({ dbMasks: masks }), http({})],
    ['socket', sock({ mutates: true, dbTables: ['libraryItems'], dbMasks: masks }), sock({ mutates: true, dbTables: ['libraryItems'] })]
  ] as [string, AnyCase, AnyCase][])('%s case: a masked "ino":"\\d+" difference in a JSON text column is no diff; an unmasked one still is', (_kind, masked, unmasked) => {
    const [l, n] = dbPair('[{"ino":"111","x":1}]', '[{"ino":"222","x":1}]')
    expect(compareDb(l, n, masked)).toEqual([])
    expect(compareDb(l, n, unmasked)).toMatchObject([{ kind: 'db', path: '/libraryItems/0/libraryFiles' }])
    const [l2, n2] = dbPair('[{"ino":"111","x":1}]', '[{"ino":"222","x":2}]')
    expect(compareDb(l2, n2, masked)).toMatchObject([{ kind: 'db', path: '/libraryItems/0/libraryFiles', legacy: '[{<MASKED>,"x":1}]', next: '[{<MASKED>,"x":2}]' }])
  })
})

describe('dbMasks validation (before any server starts)', () => {
  const http = (over: Partial<ContractCase>): ContractCase => ({ name: 'h', method: 'GET', path: '/x', as: 'root', ...over })
  test('a mask on a table outside dbTables, or on a case that does not mutate or has no dbTables, fails the run', () => {
    const masks = { libraryItems: ['x'] }
    expect(() => runGroups([http({ mutates: true, dbTables: ['users'], dbMasks: masks })])).toThrow('dbMasks "libraryItems" is not in dbTables')
    expect(() => runGroups([http({ dbTables: ['libraryItems'], dbMasks: masks })])).toThrow('`dbMasks` applies only to the `dbTables` of a mutating case')
    expect(() => runGroups([sock({ mutates: true, dbMasks: masks })])).toThrow('`dbMasks` applies only to the `dbTables` of a mutating case')
    expect(runGroups([http({ mutates: true, dbTables: ['libraryItems'], dbMasks: masks })])).toHaveLength(1)
  })

  test('a client named like a dbTables table fails the run (their allow pointers would clash)', () => {
    expect(() => runGroups([sock({ clients: { users: { as: 'admin' } }, mutates: true, dbTables: ['users'] })])).toThrow('client "users" has the name of a dbTables table')
  })
})

describe('contentBase64', () => {
  test('a multipart file sent as base64 bytes 0x00 0xff arrives unchanged', async () => {
    const stub = Bun.serve({ port: 0, fetch: async (req) => new Response(Buffer.from(await ((await req.formData()).get('f') as File).arrayBuffer()).toString('hex')) })
    try {
      const handle = { ...server, baseUrl: `http://127.0.0.1:${stub.port}` }
      const res = await capture(handle, tokens, { method: 'POST', path: '/u', as: 'user', multipart: { files: [{ field: 'f', filename: 'b.bin', contentBase64: Buffer.from([0x00, 0xff]).toString('base64') }] } })
      expect(new TextDecoder().decode(res.body)).toBe('00ff')
    } finally {
      stub.stop(true)
    }
  })

  test('a multipart file with neither or both of content / contentBase64 is a harness error', async () => {
    for (const file of [
      { field: 'f', filename: 'none.bin' },
      { field: 'f', filename: 'both.bin', content: 'a', contentBase64: 'YQ==' }
    ]) {
      await expect(capture(server, tokens, { method: 'POST', path: '/u', as: 'user', multipart: { files: [file] } })).rejects.toThrow(`multipart file "${file.filename}" needs exactly one of \`content\` / \`contentBase64\``)
    }
  })
})

describe('runGroups and selection with socket cases', () => {
  const http = (name: string, over: Partial<ContractCase> = {}): ContractCase => ({ name, method: 'GET', path: '/x', as: 'root', ...over })
  const all: AnyCase[] = [http('a'), sock({ name: 'sockets: auth one', clients: { c: { as: 'user' } } }), sock({ name: 'sockets: presence', mutates: true, clients: { c: { as: 'admin' } }, steps: [{ http: { method: 'GET', path: '/x', as: 'tagged' } }] }), sock({ name: 'sockets: auth two' })]

  test('read-only socket cases share the read-only pair, after the HTTP cases; mutating ones get their own, with the actors of clients and http steps', () => {
    const groups = runGroups(all)
    expect(groups.map((g) => g.cases.map((c) => c.name))).toEqual([['a', 'sockets: auth one', 'sockets: auth two'], ['sockets: presence']])
    expect([...groups[0]!.actors].sort()).toEqual(['root', 'user'])
    expect([...groups[1]!.actors].sort()).toEqual(['admin', 'tagged'])
  })

  test('{{stubOrigin}} in a socket step starts the stub', () => {
    expect(needsStub([sock()])).toBe(false)
    expect(needsStub([sock({ steps: [{ http: { method: 'GET', path: '/x?u={{stubOrigin}}', as: 'root' } }] })])).toBe(true)
    expect(needsStub([sock({ steps: [{ client: 'c', emit: 'e', args: ['{{stubOrigin}}'] }] })])).toBe(true)
  })

  test('--shard includes socket cases', () => {
    const groups = runGroups(all)
    const parts = [1, 2].flatMap((i) => selectShard(groups, { index: i, total: 2 }))
    expect(parts.flatMap((g) => g.cases.map((c) => c.name)).sort()).toEqual(all.map((c) => c.name).sort())
  })

  test("--case 'sockets: auth' selects by substring (as for HTTP cases); the default lists every HTTP and socket case", () => {
    expect(selectCases('sockets: auth', all).map((c) => c.name)).toEqual(['sockets: auth one', 'sockets: auth two'])
    expect(selectCases(undefined, all)).toHaveLength(4)
    const real = selectCases(undefined)
    expect(real.some((c) => c.name.startsWith('sockets: '))).toBe(true)
    expect(new Set(real.map((c) => c.name)).size).toBe(real.length)
  })
})

describe('shared socket cases', () => {
  test('every name starts with "sockets: " and needs no unknown client', async () => {
    const d = path.resolve(import.meta.dir, '../sockets')
    for (const c of await loadCaseFiles<SocketCase>(d, 'socketCases')) {
      expect(c.name).toStartWith('sockets: ')
      for (const s of c.steps) {
        const ref = 'connect' in s ? s.connect : 'disconnect' in s ? s.disconnect : 'client' in s ? s.client : undefined
        if (ref !== undefined) expect(Object.keys(c.clients)).toContain(ref)
      }
    }
  })
})
