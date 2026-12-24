import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FIXTURE_DB, PASSWORDS } from './auth/helpers'

const SQLITE = process.env.SQLITE_CUSTOM_LIB_PATH ?? ''
const LAST_CHECK = '2026-01-02 03:04:05.000 +00:00'

/** The fixture database, its outside servers all at `outside` and its podcast library in `podcasts`. */
function prepareDatabase(path: string, outside: string, podcasts: string) {
  copyFileSync(FIXTURE_DB, path)
  const db = new Database(path)
  const { value } = db.query("SELECT value FROM settings WHERE key = 'server-settings'").get() as { value: string }
  const openid = Object.fromEntries(['IssuerURL', 'AuthorizationURL', 'TokenURL', 'UserInfoURL', 'JwksURL'].map((name) => [`authOpenID${name}`, `${outside}/openid/${name}`]))
  const settings = { ...JSON.parse(value), ...openid, authOpenIDClientID: 'abs', authOpenIDClientSecret: 'test-only', authOpenIDTokenSigningAlgorithm: 'RS256', authActiveAuthMethods: ['local', 'openid'] }
  db.run("UPDATE settings SET value = ? WHERE key = 'server-settings'", [JSON.stringify(settings)])
  db.run('UPDATE podcasts SET feedURL = ?, lastEpisodeCheck = ?', [`${outside}/new-episodes`, LAST_CHECK])
  const id = (sql: string) => (db.query(sql).get() as { id: string }).id
  const ids = {
    author: id("SELECT id FROM authors WHERE imagePath IS NOT NULL"),
    book: id("SELECT id FROM libraryItems WHERE mediaType = 'book'"),
    podcast: id("SELECT id FROM libraryItems WHERE mediaType = 'podcast'"),
    podcastLibrary: id("SELECT id FROM libraries WHERE mediaType = 'podcast'"),
    podcastFolder: id("SELECT f.id FROM libraryFolders f JOIN libraries l ON l.id = f.libraryId WHERE l.mediaType = 'podcast'")
  }
  db.run('UPDATE libraryFolders SET path = ? WHERE id = ?', [podcasts, ids.podcastFolder])
  db.close()
  return ids
}

// The whole process: the outgoing requests are ended once and for all, which no other test in this process would survive.
test('a stop does not wait for outside servers that never finish: exit 0, no error in the log, nothing half done', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'abs-stop-outgoing-'))
  const [podcasts, authors] = [join(dir, 'podcasts'), join(dir, 'metadata/authors')]
  for (const path of [join(dir, 'config'), podcasts, authors]) mkdirSync(path, { recursive: true })
  const asked = new Set<string>()
  const connections = new Set<Socket>()
  const silent = createServer((socket) => {
    connections.add(socket)
    socket.on('data', (data) => {
      const path = String(data).split(/[ ?]/)[1]!
      asked.add(path)
      if (path === '/author.jpg') socket.write(`HTTP/1.1 200 OK\r\nContent-Type: image/jpeg\r\nContent-Length: 900000\r\n\r\n${'x'.repeat(200_000)}`)
    })
    socket.on('error', () => {})
  })
  await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve))
  const outside = `http://127.0.0.1:${(silent.address() as AddressInfo).port}`
  const database = join(dir, 'config/absdatabase.sqlite')
  const ids = prepareDatabase(database, outside, podcasts)
  const authorImage = join(authors, `${ids.author}.jpg`)
  writeFileSync(authorImage, 'the old image')

  const env = { PATH: process.env.PATH!, SQLITE_CUSTOM_LIB_PATH: SQLITE, NODE_ENV: 'production', PORT: '0', CONFIG_PATH: join(dir, 'config'), METADATA_PATH: join(dir, 'metadata'), BACKUP_PATH: join(dir, 'backups'), SKIP_BINARIES_CHECK: '1', FFMPEG_PATH: 'ffmpeg', FFPROBE_PATH: 'ffprobe', HOST: '127.0.0.1', SSRF_REQUEST_FILTER_WHITELIST: '127.0.0.1' }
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
    const send = (path: string, body?: object, method = body ? 'POST' : 'GET') => fetch(base + path, { method, headers, body: body && JSON.stringify(body), redirect: 'manual' })
    const json = async (answer: Promise<Response>) => (await answer).json() as Promise<any>
    headers.authorization = `Bearer ${(await json(send('/login', { username: 'root', password: PASSWORDS.root }))).user.accessToken}`
    const { provider } = await json(send('/api/custom-metadata-providers', { name: 'Silent', url: `${outside}/provider`, mediaType: 'book' }))
    await send('/api/notifications', { appriseApiUrl: `${outside}/apprise` }, 'PATCH')
    const { notifications } = await json(send('/api/notifications', { eventName: 'onTest', urls: ['test://x'], titleTemplate: 't', bodyTemplate: 'b', enabled: true }))
    const signIn = await send(`/auth/openid?callback=${encodeURIComponent(`${base}/login`)}`)
    const cookie = signIn.headers.getSetCookie().map((line) => line.split(';')[0]).join('; ')
    const state = new URL(signIn.headers.get('location')!).searchParams.get('state')

    const answers = [
      send('/api/podcasts/feed', { rssFeed: `${outside}/feed` }),
      send(`/api/podcasts/${ids.podcast}/checknew`),
      send('/api/podcasts', { libraryId: ids.podcastLibrary, folderId: ids.podcastFolder, path: join(podcasts, 'New'), media: { metadata: { title: 'New', imageUrl: `${outside}/podcast.jpg` } } }),
      send(`/api/items/${ids.book}/cover`, { url: `${outside}/cover.jpg` }),
      send(`/api/authors/${ids.author}/image`, { url: `${outside}/author.jpg` }),
      send(`/api/search/books?title=x&provider=custom-${provider.id}`),
      send(`/api/notifications/${notifications.at(-1).id}/test`),
      send(`/auth/openid/config?issuer=${encodeURIComponent(`${outside}/issuer`)}`),
      fetch(`${base}/auth/openid/callback?code=x&state=${state}`, { headers: { cookie }, redirect: 'manual' })
    ].map((answer) => answer.then((res) => res.status, () => 'cut off'))
    for (const end = Date.now() + 5000; asked.size < answers.length && Date.now() < end; ) await Bun.sleep(20)
    expect([...asked].sort()).toEqual(['/apprise', '/author.jpg', '/cover.jpg', '/feed', '/issuer/.well-known/openid-configuration', '/new-episodes', '/openid/TokenURL', '/podcast.jpg', '/provider/search'])
    await Bun.sleep(100) // the part of the author image is on its way to the disk

    const begin = performance.now()
    server.kill('SIGTERM')
    expect(await server.exited).toBe(0)
    expect(performance.now() - begin).toBeLessThan(5000)
    // Each handler saw an ordinary network failure and answered it.
    expect(await Promise.all(answers)).not.toContain('cut off')
    expect((await errors).split('\n').filter((line) => /ERROR|FATAL/.test(line))).toEqual([])

    expect(readdirSync(authors)).toEqual([`${ids.author}.jpg`])
    expect(readFileSync(authorImage, 'utf8')).toBe('the old image')
    const db = new Database(database, { readonly: true })
    // The next check has to look for the episodes that this one did not get.
    expect(db.query('SELECT lastEpisodeCheck FROM podcasts WHERE feedURL = ?').get(`${outside}/new-episodes`)).toEqual({ lastEpisodeCheck: LAST_CHECK })
    db.close()
  } finally {
    server.kill('SIGKILL')
    for (const socket of connections) socket.destroy()
    silent.close()
    rmSync(dir, { recursive: true, force: true })
  }
}, 40_000)
