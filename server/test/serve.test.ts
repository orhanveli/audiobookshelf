import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { createConnection } from 'node:net'
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hono } from 'hono'
import { io } from 'socket.io-client'
import { startBackground } from '../src/background'
import { assertCoreServices } from '../src/composition'
import { loadConfig } from '../src/config'
import type { AppEnv } from '../src/app'
import { bodyParser } from '../src/http/body'
import { receiveUpload } from '../src/http/upload'
import type { SocketService } from '../src/realtime/socket-service'
import { listeningMessage, socketAwareFetch, startServer, stopServer } from '../src/serve'
import { LogLevel } from '../src/lib/logger'
import { BASE, logPrefix, logs, makeApp, useTempDir } from './auth/helpers'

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

  test('the idle timeout is not lifted before the handler runs, not even for multipart requests', async () => {
    const calls: unknown[] = []
    const server = startServer(() => new Response('ok'), loadConfig({ PORT: '0', HOST: '127.0.0.1' }))
    const timeout = server.timeout.bind(server)
    server.timeout = (request: Request, seconds: number) => (calls.push([request.url, seconds]), timeout(request, seconds))
    try {
      await fetch(`http://127.0.0.1:${server.port}/`, { method: 'POST', body: new FormData() })
      expect(calls).toEqual([])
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

describe('stopServer', () => {
  const noSockets = { handleRequest: () => undefined } as unknown as SocketService
  const serve = (fetch: (request: Request) => Response | Promise<Response>) => startServer(socketAwareFetch(noSockets, { fetch }), loadConfig({ PORT: '0', HOST: '127.0.0.1' }))
  const timed = async (run: Promise<void>) => {
    const begin = performance.now()
    await run
    return performance.now() - begin
  }

  test('a handler that works longer than the grace period is waited for, and its answer arrives', async () => {
    const server = serve(() => Bun.sleep(500).then(() => new Response('pong')))
    const answer = fetch(`http://127.0.0.1:${server.port}/`).then((res) => res.text(), String)
    await Bun.sleep(30)
    await stopServer(server, 100)
    expect(await answer).toBe('pong')
  })

  test('also when its client has gone: the work goes on', async () => {
    let ended = false
    const server = serve(async () => {
      await Bun.sleep(500)
      ended = true
      return new Response('pong')
    })
    const client = new AbortController()
    const answer = fetch(`http://127.0.0.1:${server.port}/`, { signal: client.signal }).catch(() => {})
    await Bun.sleep(30)
    client.abort()
    await answer
    await stopServer(server, 100)
    expect(ended).toBe(true)
  })

  test('a client that does not read its download is cut off', async () => {
    const server = serve(() => new Response(new Uint8Array(64 * 1024 * 1024)))
    const reader = (await fetch(`http://127.0.0.1:${server.port}/`)).body!.getReader()
    await reader.read()
    expect(await timed(stopServer(server, 200))).toBeWithin(190, 2000)
    await reader.cancel().catch(() => {})
  })

  /** A server that takes an upload and then works on it for 500 ms, and a connection to it. */
  async function uploading(head: string, start: string) {
    const app = new Hono<AppEnv>()
    let received!: () => void
    const complete = new Promise<void>((resolve) => (received = resolve))
    app.use(bodyParser)
    app.post('/', async (c) => {
      if (c.req.header('content-type')!.startsWith('multipart')) await receiveUpload(c, { tmpDir: join(dir, 'tmp') })
      received()
      await Bun.sleep(500)
      return c.text('stored')
    })
    app.onError((_error, c) => c.text('failed', 500))
    const server = startServer(socketAwareFetch(noSockets, app), loadConfig({ PORT: '0', HOST: '127.0.0.1' }))
    const socket = createConnection({ port: server.port!, host: '127.0.0.1' })
    let answer = ''
    socket.on('data', (data) => (answer += data)).on('error', () => {})
    socket.write(`POST / HTTP/1.1\r\nHost: x\r\n${head}\r\n\r\n${start}`)
    await Bun.sleep(100)
    return { server, socket, complete, answer: () => answer }
  }
  const part = '--x\r\nContent-Disposition: form-data; name="f"; filename="a.txt"\r\n\r\nhalf'
  const end = '\r\n--x--\r\n'

  test.each([
    ['an upload', 'Content-Type: multipart/form-data; boundary=x\r\nContent-Length: 1000', part],
    ['a JSON body', 'Content-Type: application/json\r\nContent-Length: 1000', '{"a":']
  ])('%s that stalls is cut off', async (_label, head, start) => {
    const { server, socket } = await uploading(head, start)
    expect(await timed(stopServer(server, 200))).toBeWithin(190, 2000)
    socket.destroy()
  })

  test('an upload that has arrived is waited for while the server works on it', async () => {
    const { server, socket, complete, answer } = await uploading(`Content-Type: multipart/form-data; boundary=x\r\nContent-Length: ${part.length + end.length}`, part)
    const stopped = stopServer(server, 300)
    await Bun.sleep(100)
    socket.write(end)
    await complete
    await stopped
    await Bun.sleep(20)
    expect(answer()).toEndWith('stored')
    socket.destroy()
  })
})

describe('a request that is cut off', () => {
  useTempDir()
  const LINE = `[Server] POST ${BASE}/login: the connection was closed before the request had arrived`
  const debugApp = async () => {
    const { app, deps } = await makeApp({ env: { PORT: '0', HOST: '127.0.0.1' } })
    deps.settings.serverSettings.logLevel = LogLevel.DEBUG
    return { app, deps }
  }

  test.each(['by its client', 'by the stop'])('%s is one debug line, no error', async (by) => {
    const { app, deps } = await debugApp()
    const debug = spyOn(console, 'debug').mockImplementation(() => {})
    const server = startServer((request, server) => app.fetch(request, { server }), deps.config)
    const socket = createConnection({ port: server.port!, host: '127.0.0.1' }).on('error', () => {})
    try {
      socket.write(`POST ${BASE}/login HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 200\r\n\r\n{"a":`)
      await Bun.sleep(100)
      if (by === 'by the stop') await server.stop(true)
      else socket.destroy()
      await Bun.sleep(100)
      expect(logs.error).not.toHaveBeenCalled()
      expect(debug.mock.calls.filter(([, line]) => line === LINE)).toHaveLength(1)
    } finally {
      debug.mockRestore()
      socket.destroy()
      await server.stop(true)
    }
  })

  test.each([
    ['another error on a closed connection', new Error('disk'), true],
    ['an AbortError while the connection is open', new DOMException('stopped', 'AbortError'), false]
  ])('%s is still logged as an error', async (_label, error, closed) => {
    const { app } = await debugApp()
    const body = new ReadableStream({ pull: (controller) => controller.error(error) })
    const res = await app.request(`${BASE}/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body, duplex: 'half', signal: closed ? AbortSignal.abort() : undefined } as RequestInit)
    expect(res.status).toBe(500)
    expect(logs.error).toHaveBeenCalledWith(logPrefix('ERROR'), `[Server] Unhandled error in POST ${BASE}/login`, error)
  })
})

describe('startServer with the socket serve options', () => {
  useTempDir()

  test('the Engine.IO polling handshake answers the open packet on both mount paths, and API requests still reach Hono', async () => {
    const { app, deps } = await makeApp({ env: { ROUTER_BASE_PATH: BASE, PORT: '0', HOST: '127.0.0.1' } })
    assertCoreServices(deps.background)
    const sockets = deps.background.sockets
    await sockets.start()
    const server = startServer(socketAwareFetch(sockets, app), deps.config, sockets.serveOptions())
    try {
      for (const path of ['/socket.io/', `${BASE}/socket.io/`]) {
        const res = await fetch(`http://127.0.0.1:${server.port}${path}?EIO=4&transport=polling`)
        expect([path, res.status]).toEqual([path, 200])
        expect(await res.text()).toStartWith('0{"sid":')
      }
      const ping = await fetch(`http://127.0.0.1:${server.port}${BASE}/ping`)
      expect([ping.status, await ping.json()]).toEqual([200, { success: true }])
    } finally {
      await server.stop(true)
      await sockets.stop()
    }
  })

  test('HOST=unix/<path> with the socket serve options answers the Engine.IO polling handshake too', async () => {
    const socketPath = join(dir, 'abs.sock')
    const { app, deps } = await makeApp({ env: { HOST: `unix/${socketPath}` } })
    assertCoreServices(deps.background)
    const sockets = deps.background.sockets
    await sockets.start()
    const server = startServer(socketAwareFetch(sockets, app), deps.config, sockets.serveOptions())
    try {
      const res = await fetch('http://localhost/socket.io/?EIO=4&transport=polling', { unix: socketPath })
      expect(await res.text()).toStartWith('0{"sid":')
    } finally {
      await server.stop(true)
      await sockets.stop()
    }
  })

  // `index.ts` order: listen first, then `afterListen` without waiting. `SocketService.start()` must bind in that same tick, or the
  // handshake is accepted and the Socket.IO connect is never answered.
  test('in production order (listen, then afterListen not awaited) a socket.io-client connect right away is answered', async () => {
    const { app, deps } = await makeApp({ env: { PORT: '0', HOST: '127.0.0.1' } })
    assertCoreServices(deps.background)
    const sockets = deps.background.sockets
    const server = startServer(socketAwareFetch(sockets, app), deps.config, sockets.serveOptions())
    void startBackground(deps.background, 'afterListen')
    const client = io(`http://127.0.0.1:${server.port}`, { path: '/socket.io/', transports: ['polling'], forceNew: true, reconnection: false })
    try {
      const connected = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), 2000)
        client.once('connect', () => (clearTimeout(timer), resolve(true)))
      })
      expect(connected).toBe(true)
    } finally {
      client.disconnect()
      await server.stop(true)
      await sockets.stop()
    }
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
