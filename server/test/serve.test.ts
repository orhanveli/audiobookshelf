import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config'
import { listeningMessage, startServer } from '../src/serve'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'abs-serve-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const fetchHandler = () => new Response('pong')

describe('startServer', () => {
  test('listens on TCP at PORT/HOST', async () => {
    const server = startServer(fetchHandler, loadConfig({ PORT: '0', HOST: '127.0.0.1' }))
    try {
      expect(server.hostname).toBe('127.0.0.1')
      expect(await (await fetch(`http://127.0.0.1:${server.port}/`)).text()).toBe('pong')
    } finally {
      await server.stop(true)
    }
  })

  // Bun's default maxRequestBodySize is 128 MB, legacy has no limit: a multi-GB audiobook upload must get through.
  test('a 200 MB request body is accepted (Bun default limit is 128 MB), read as a stream', async () => {
    const server = startServer(async (request) => {
      let bytes = 0
      for await (const chunk of request.body!) bytes += chunk.length
      return new Response(String(bytes))
    }, loadConfig({ PORT: '0', HOST: '127.0.0.1' }))
    try {
      const chunk = new Uint8Array(1024 * 1024)
      let sent = 0
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent++ < 200) controller.enqueue(chunk)
          else controller.close()
        }
      })
      const res = await fetch(`http://127.0.0.1:${server.port}/`, { method: 'POST', body, duplex: 'half' } as RequestInit)
      expect([res.status, await res.text()]).toEqual([200, String(200 * 1024 * 1024)])
    } finally {
      await server.stop(true)
    }
  })

  test('multipart uploads lift the idle timeout, other requests keep it', async () => {
    const calls: Array<[string | null, number]> = []
    const server = startServer(() => new Response('ok'), loadConfig({ PORT: '0', HOST: '127.0.0.1' }))
    const timeout = server.timeout.bind(server)
    server.timeout = (request: Request, seconds: number) => (calls.push([request.headers.get('content-type'), seconds]), timeout(request, seconds))
    try {
      await fetch(`http://127.0.0.1:${server.port}/`, { method: 'POST', body: new FormData() })
      await fetch(`http://127.0.0.1:${server.port}/`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } })
      expect(calls.map(([type, seconds]) => [type?.split(';')[0], seconds])).toEqual([['multipart/form-data', 0]])
    } finally {
      await server.stop(true)
    }
  })

  test('HOST=unix/<path> listens on that unix socket, world read/writable like legacy (chmod 666)', async () => {
    const socket = join(dir, 'abs.sock')
    const server = startServer(fetchHandler, loadConfig({ HOST: `unix/${socket}` }))
    try {
      expect(server.port).toBeUndefined()
      expect(statSync(socket).mode & 0o777).toBe(0o666)
      expect(await (await fetch('http://localhost/', { unix: socket })).text()).toBe('pong')
    } finally {
      await server.stop(true)
    }
    expect(existsSync(socket)).toBe(false) // removed on stop, so a restart can bind again
  })
})

describe('listeningMessage (legacy Server.js log line)', () => {
  const cfg = (env: Record<string, string>) => loadConfig({ CONFIG_PATH: '/c', ...env })

  test('no HOST: "Listening on port :<port>"', () => {
    expect(listeningMessage(cfg({}), 3333)).toBe('Listening on port :3333')
  })

  test('an IPv4 or name HOST: http://<host>:<port>', () => {
    expect(listeningMessage(cfg({ HOST: '127.0.0.1' }), 41234)).toBe('Listening on http://127.0.0.1:41234')
    expect(listeningMessage(cfg({ HOST: 'localhost' }), 80)).toBe('Listening on http://localhost:80')
  })

  test('an IPv6 HOST goes in brackets', () => {
    expect(listeningMessage(cfg({ HOST: '::1' }), 3333)).toBe('Listening on http://[::1]:3333')
  })

  test('a unix socket HOST names the socket path', () => {
    expect(listeningMessage(cfg({ HOST: 'unix//run/abs.sock' }), 3333)).toBe('Listening on unix socket /run/abs.sock')
  })
})
