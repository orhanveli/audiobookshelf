import { expect, test } from 'bun:test'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer, type AddressInfo, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FIXTURE_DB, PASSWORDS } from './auth/helpers'

// The whole process: the outgoing requests are ended once and for all, which no other test in this process would survive.
test('a stop does not wait for outside servers that never answer: exit 0', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'abs-stop-outgoing-'))
  mkdirSync(join(dir, 'config'))
  copyFileSync(FIXTURE_DB, join(dir, 'config/absdatabase.sqlite'))
  const asked = new Set<string>()
  const connections = new Set<Socket>()
  const silent = createServer((socket) => {
    connections.add(socket)
    socket.on('data', (data) => asked.add(String(data).split(/[ ?]/)[1]!)).on('error', () => {})
  })
  await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve))
  const outside = `http://127.0.0.1:${(silent.address() as AddressInfo).port}`

  const env = { PATH: process.env.PATH!, SQLITE_CUSTOM_LIB_PATH: process.env.SQLITE_CUSTOM_LIB_PATH ?? '', NODE_ENV: 'production', PORT: '0', CONFIG_PATH: join(dir, 'config'), METADATA_PATH: join(dir, 'metadata'), BACKUP_PATH: join(dir, 'backups'), SKIP_BINARIES_CHECK: '1', FFMPEG_PATH: 'ffmpeg', FFPROBE_PATH: 'ffprobe', HOST: '127.0.0.1', SSRF_REQUEST_FILTER_WHITELIST: '127.0.0.1' }
  const server = Bun.spawn([process.execPath, join(import.meta.dir, '../src/index.ts')], { cwd: dir, env, stdout: 'pipe', stderr: 'pipe', timeout: 30_000 })
  const errors = new Response(server.stderr).text()
  try {
    let log = ''
    const reader = server.stdout.getReader()
    const decoder = new TextDecoder()
    let port: string | undefined
    while (!(port = /Listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(log)?.[1])) {
      const { done, value } = await reader.read()
      if (done) throw new Error(`the server ended: ${log}${await errors}`)
      log += decoder.decode(value)
    }
    void (async () => { while (!(await reader.read()).done); })()

    const base = `http://127.0.0.1:${port}/audiobookshelf`
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    const send = (path: string, body?: object) => fetch(base + path, { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body) })
    const { user } = (await (await send('/login', { username: 'root', password: PASSWORDS.root })).json()) as any
    headers.authorization = `Bearer ${user.accessToken}`
    const { provider } = (await (await send('/api/custom-metadata-providers', { name: 'Silent', url: `${outside}/provider`, mediaType: 'book' })).json()) as any
    const answers = [
      send('/api/podcasts/feed', { rssFeed: `${outside}/feed` }),
      send(`/auth/openid/config?issuer=${encodeURIComponent(`${outside}/issuer`)}`),
      send(`/api/search/books?title=x&provider=custom-${provider.id}`)
    ].map((answer) => answer.then((res) => res.status, () => 'cut off'))
    for (const end = Date.now() + 5000; asked.size < answers.length && Date.now() < end; ) await Bun.sleep(20)
    expect([...asked].sort()).toEqual(['/feed', '/issuer/.well-known/openid-configuration', '/provider/search'])

    const begin = performance.now()
    server.kill('SIGTERM')
    expect(await server.exited).toBe(0)
    expect(performance.now() - begin).toBeLessThan(5000)
    // Each handler saw an ordinary network failure and answered it.
    expect(await Promise.all(answers)).not.toContain('cut off')
  } finally {
    server.kill('SIGKILL')
    for (const socket of connections) socket.destroy()
    silent.close()
    rmSync(dir, { recursive: true, force: true })
  }
}, 40_000)
