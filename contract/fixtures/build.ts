// Builds the contract fixture by driving the legacy server over HTTP, so the DB is exactly what legacy produces.
// Run: FFMPEG_PATH=... FFPROBE_PATH=... bun contract/fixtures/build.ts   (needs `scripts/fetch-legacy.sh && cd legacy && npm run build:server` first)
import { cpSync, existsSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { FIXTURE_API_KEY_NAME, FIXTURE_USERS } from './users'

const FIXTURES = import.meta.dir
const REPO = resolve(FIXTURES, '../..')
const MEDIA = join(FIXTURES, 'media')
const DATA = join(FIXTURES, 'data')
const LEGACY_ENTRY = join(REPO, 'legacy/dist-server/index.js')

// Where legacy runs during the build. Its absolute paths end up in the DB, and legacy scans with realpath, so the base must be
// symlink-free: CONTRACT_BUILD_TMP (created if missing) or os.tmpdir(), both resolved with realpath (macOS /tmp and /var are symlinks).
// The roots are recorded in data/build-roots.json, which is what the harness rewrites, so any base works.
const TMP_BASE = (() => {
  const base = process.env.CONTRACT_BUILD_TMP ?? tmpdir()
  mkdirSync(base, { recursive: true })
  return realpathSync(base)
})()
const BUILD_ROOTS = {
  media: join(TMP_BASE, 'abs-contract-media'),
  config: join(TMP_BASE, 'abs-contract-build/config'),
  metadata: join(TMP_BASE, 'abs-contract-build/metadata')
}

function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} must be set to an absolute path (e.g. ${name}=/path/to/${name === 'FFMPEG_PATH' ? 'ffmpeg' : 'ffprobe'})`)
  return value
}
const FFMPEG = requireEnv('FFMPEG_PATH')
const FFPROBE = requireEnv('FFPROBE_PATH')
const FIXTURE_DEVICE_ID = 'contract-device' // one device id for every play/local request, so `devices` ends with one row

function run(cmd: string[]): void {
  const proc = Bun.spawnSync(cmd, { stdout: 'pipe', stderr: 'pipe' })
  if (proc.exitCode !== 0) throw new Error(`${cmd.join(' ')} failed (${proc.exitCode}): ${proc.stderr.toString().slice(-400)}`)
}

// ---------- media ----------

function ffmpeg(args: string[], out: string): void {
  if (existsSync(out)) return // keep committed bytes stable across runs
  mkdirSync(dirname(out), { recursive: true })
  run([FFMPEG, '-y', '-loglevel', 'error', ...args, '-fflags', '+bitexact', out])
}

function sine(freq: number, seconds: number): string[] {
  return ['-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=${seconds}:sample_rate=22050`]
}

function tags(t: Record<string, string>): string[] {
  return Object.entries(t).flatMap(([k, v]) => ['-metadata', `${k}=${v}`])
}

// Minimal stored (uncompressed) zip: an EPUB needs `mimetype` first and uncompressed, so this avoids a zip CLI dependency.
function storedZip(files: [string, string][]): Uint8Array {
  const enc = new TextEncoder()
  const chunks: Uint8Array[] = []
  const central: Uint8Array[] = []
  let offset = 0
  for (const [name, text] of files) {
    const nameBytes = enc.encode(name)
    const data = enc.encode(text)
    const crc = Bun.hash.crc32(data)
    const local = new DataView(new ArrayBuffer(30))
    local.setUint32(0, 0x04034b50, true)
    local.setUint16(4, 20, true)
    local.setUint16(10, 0, true)
    local.setUint16(12, 0x21, true) // fixed DOS date 1980-01-01 for reproducible bytes
    local.setUint32(14, crc, true)
    local.setUint32(18, data.length, true)
    local.setUint32(22, data.length, true)
    local.setUint16(26, nameBytes.length, true)
    const cd = new DataView(new ArrayBuffer(46))
    cd.setUint32(0, 0x02014b50, true)
    cd.setUint16(4, 20, true)
    cd.setUint16(6, 20, true)
    cd.setUint16(14, 0x21, true)
    cd.setUint32(16, crc, true)
    cd.setUint32(20, data.length, true)
    cd.setUint32(24, data.length, true)
    cd.setUint16(28, nameBytes.length, true)
    cd.setUint32(42, offset, true)
    chunks.push(new Uint8Array(local.buffer), nameBytes, data)
    central.push(new Uint8Array(cd.buffer), nameBytes)
    offset += 30 + nameBytes.length + data.length
  }
  const centralSize = central.reduce((n, c) => n + c.length, 0)
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, files.length, true)
  end.setUint16(10, files.length, true)
  end.setUint32(12, centralSize, true)
  end.setUint32(16, offset, true)
  return Buffer.concat([...chunks, ...central, new Uint8Array(end.buffer)])
}

function buildEpub(out: string): void {
  if (existsSync(out)) return
  mkdirSync(dirname(out), { recursive: true })
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="id">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Ebook Only</dc:title>
    <dc:creator>Author Three</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2020-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="c1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="c1"/></spine>
</package>`
  const page = (title: string, body: string) => `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>${title}</title></head><body>${body}</body></html>`
  writeFileSync(
    out,
    storedZip([
      ['mimetype', 'application/epub+zip'],
      ['META-INF/container.xml', `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`],
      ['content.opf', opf],
      ['nav.xhtml', page('Contents', '<nav epub:type="toc"><ol><li><a href="chapter1.xhtml">Chapter 1</a></li></ol></nav>')],
      ['chapter1.xhtml', page('Chapter 1', '<h1>Chapter 1</h1><p>Fixture text.</p>')]
    ])
  )
}

function generateMedia(): void {
  const b1 = join(MEDIA, 'books/Author One/Series A/Book 1')
  ffmpeg([...sine(440, 3), '-ac', '1', '-b:a', '24k', ...tags({ title: 'Book 1 Part 1', artist: 'Author One', album: 'Book 1', track: '1' })], join(b1, '01.mp3'))
  ffmpeg([...sine(523, 3), '-ac', '1', '-b:a', '24k', ...tags({ title: 'Book 1 Part 2', artist: 'Author One', album: 'Book 1', track: '2' })], join(b1, '02.mp3'))

  const solo = join(MEDIA, 'books/Author Two/Book Solo')
  const chapters = join(solo, '.chapters.ffmetadata')
  if (!existsSync(join(solo, 'book.m4b'))) {
    mkdirSync(solo, { recursive: true })
    writeFileSync(chapters, ';FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=2000\ntitle=Chapter One\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=2000\nEND=4000\ntitle=Chapter Two\n')
  }
  ffmpeg([...sine(330, 4), '-i', chapters, '-map', '0:a', '-map_metadata', '1', '-map_chapters', '1', '-c:a', 'aac', '-ac', '1', '-b:a', '24k', ...tags({ title: 'Book Solo', artist: 'Author Two', album: 'Book Solo' }), '-f', 'ipod'], join(solo, 'book.m4b'))
  rmSync(chapters, { force: true })
  ffmpeg(['-f', 'lavfi', '-i', 'color=c=0x336699:s=64x64', '-frames:v', '1'], join(solo, 'cover.jpg'))

  buildEpub(join(MEDIA, 'books/Author Three/Ebook Only/book.epub'))

  const pod = join(MEDIA, 'podcasts/Fixture Podcast')
  ffmpeg([...sine(262, 2), '-ac', '1', '-b:a', '24k', ...tags({ title: 'Episode One', artist: 'Fixture Podcast', album: 'Fixture Podcast' })], join(pod, 'ep1.mp3'))
  ffmpeg([...sine(294, 2), '-ac', '1', '-b:a', '24k', ...tags({ title: 'Episode Two', artist: 'Fixture Podcast', album: 'Fixture Podcast' })], join(pod, 'ep2.mp3'))
}

// ---------- legacy server ----------

async function freePort(): Promise<number> {
  const probe = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } })
  const port = probe.port
  probe.stop(true)
  return port
}

async function api<T = any>(base: string, method: string, path: string, opts: { token?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<T> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}), ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}), ...opts.headers },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${text.slice(0, 300)}`)
  try {
    return JSON.parse(text) as T
  } catch {
    return text as T
  }
}

async function waitFor<T>(what: string, probe: () => Promise<T | null | false>, timeoutMs = 60_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await probe().catch(() => null)
    if (value) return value
    await Bun.sleep(250)
  }
  throw new Error(`timed out waiting for ${what}`)
}

async function login(base: string, who: keyof typeof FIXTURE_USERS): Promise<string> {
  const { username, password } = FIXTURE_USERS[who]
  const res = await api(base, 'POST', '/login', { body: { username, password }, headers: { 'x-return-tokens': 'true' } })
  return res.user.accessToken
}

async function buildViaLegacy(base: string, authorImageUrl: string): Promise<{ counts: Record<string, number> }> {
  await api(base, 'POST', '/init', { body: { newRoot: FIXTURE_USERS.root } })
  const root = await login(base, 'root')

  // Libraries first so the restricted user can reference the book library.
  const bookLib = (await api(base, 'POST', '/api/libraries', { token: root, body: { name: 'Books', mediaType: 'book', folders: [{ fullPath: `${BUILD_ROOTS.media}/books` }] } })).id as string
  const podLib = (await api(base, 'POST', '/api/libraries', { token: root, body: { name: 'Podcasts', mediaType: 'podcast', folders: [{ fullPath: `${BUILD_ROOTS.media}/podcasts` }] } })).id as string

  const mk = async (who: 'admin' | 'user' | 'restricted' | 'guest' | 'tagged', type: string, extra: Record<string, unknown> = {}) =>
    (await api(base, 'POST', '/api/users', { token: root, body: { ...FIXTURE_USERS[who], type, isActive: true, ...extra } })).user.id as string
  const adminId = await mk('admin', 'admin')
  // Book Solo becomes explicit below and this user's sessions and bookmarks are on it, so it may see explicit items.
  await mk('user', 'user', { permissions: { accessAllLibraries: true, accessExplicitContent: true } })
  await mk('restricted', 'user', { permissions: { accessAllLibraries: false }, librariesAccessible: [bookLib] })
  await mk('guest', 'guest')
  // Sees everything except items tagged `adult` and explicit items (so only `Ebook Only` and the podcast).
  await mk('tagged', 'user', {
    permissions: { accessAllLibraries: true, accessAllTags: false, selectedTagsNotAccessible: true, accessExplicitContent: false },
    itemTagsSelected: ['adult']
  })

  // Scans are async (POST returns 200 at once): wait for the expected items, then for the scan task to finish.
  const expected: [string, number][] = [[bookLib, 3], [podLib, 1]]
  for (const [id] of expected) await api(base, 'POST', `/api/libraries/${id}/scan`, { token: root })
  for (const [id, n] of expected) {
    await waitFor(`${n} items in library ${id}`, async () => (await api(base, 'GET', `/api/libraries/${id}/items?limit=0`, { token: root })).total === n)
  }
  await waitFor('scan tasks to finish', async () => (await api(base, 'GET', '/api/tasks', { token: root })).tasks.every((t: any) => t.isFinished || t.isFailed))

  const bookItems: any[] = (await api(base, 'GET', `/api/libraries/${bookLib}/items`, { token: root })).results
  const byTitle = (title: string) => {
    const item = bookItems.find((i) => i.media.metadata.title === title)
    if (!item) throw new Error(`scan did not produce book "${title}"; got ${bookItems.map((i) => i.media.metadata.title).join(', ')}`)
    return item
  }
  const book1 = byTitle('Book 1')
  const solo = byTitle('Book Solo')
  byTitle('Ebook Only')

  const podItem = (await api(base, 'GET', `/api/libraries/${podLib}/items`, { token: root })).results[0]
  const podExpanded = await api(base, 'GET', `/api/items/${podItem.id}?expanded=1`, { token: root })
  const episodes: any[] = podExpanded.media.episodes
  if (episodes.length !== 2) throw new Error(`expected 2 podcast episodes, got ${episodes.length}`)

  const apiKey = (await api(base, 'POST', '/api/api-keys', { token: root, body: { name: FIXTURE_API_KEY_NAME, userId: adminId, isActive: true } })).apiKey
  writeFileSync(join(FIXTURES, 'api-key.json'), JSON.stringify({ name: FIXTURE_API_KEY_NAME, id: apiKey.id, token: apiKey.apiKey }, null, 2) + '\n')

  await api(base, 'POST', '/api/collections', { token: root, body: { libraryId: bookLib, name: 'Fixture Collection', description: 'Contract fixture collection', books: [book1.id, solo.id] } })

  const user = await login(base, 'user')
  await api(base, 'POST', '/api/playlists', { token: user, body: { libraryId: bookLib, name: 'Fixture Playlist', items: [{ libraryItemId: book1.id }, { libraryItemId: solo.id }] } })

  await api(base, 'POST', '/api/share/mediaitem', { token: root, body: { slug: 'fixture-share', mediaItemType: 'book', mediaItemId: book1.media.id, expiresAt: 0, isDownloadable: true } })
  await api(base, 'POST', `/api/feeds/item/${book1.id}/open`, { token: root, body: { serverAddress: 'http://localhost:3333', slug: 'fixture-feed', metadataDetails: { preventIndexing: true } } })

  // ---- Plan 2 extension: everything below goes through legacy's HTTP API ----
  await api(base, 'PATCH', `/api/items/${book1.id}/media`, { token: root, body: { tags: ['adult'], metadata: { genres: ['Fiction'], narrators: ['Narrator Two'] } } })
  await api(base, 'PATCH', `/api/items/${solo.id}/media`, {
    token: root,
    body: { metadata: { genres: ['Fiction', 'Mystery'], narrators: ['Narrator One'], publisher: 'Fixture Press', language: 'English', publishedYear: '2020', explicit: true } }
  })

  const authors: any[] = (await api(base, 'GET', `/api/libraries/${bookLib}/authors`, { token: root })).authors
  const authorOne = authors.find((a) => a.name === 'Author One')
  if (!authorOne) throw new Error(`author "Author One" missing; got ${authors.map((a) => a.name).join(', ')}`)
  await api(base, 'POST', `/api/authors/${authorOne.id}/image`, { token: root, body: { url: authorImageUrl } })

  // Sessions: one device id everywhere. startSession closes the device's open session, and we close each anyway.
  // Every session must last more than 3 s: legacy deletes shorter ones at startup (`Database.cleanDatabase`), checked below (P2-R11).
  const deviceInfo = { deviceId: FIXTURE_DEVICE_ID, clientName: 'contract', manufacturer: 'contract', model: 'fixture' }
  const playBody = { deviceInfo, mediaPlayer: 'contract', supportedMimeTypes: ['audio/mp4', 'audio/mpeg'] }
  const now = Date.now()
  // Legacy's login payload lists `mediaProgress` without an ORDER BY, and the planner picks rowid or index order from ANALYZE stats.
  // Creating the `user` progress rows in ascending media item id makes both orders equal, so the fixture is deterministic (P2-R4).
  const progressSteps: [string, () => Promise<void>][] = [
    [
      solo.media.id,
      async () => {
        const session = await api(base, 'POST', `/api/items/${solo.id}/play`, { token: user, body: playBody })
        await api(base, 'POST', `/api/session/${session.id}/sync`, { token: user, body: { timeListened: 2, currentTime: 1 } })
        await api(base, 'POST', `/api/session/${session.id}/sync`, { token: user, body: { timeListened: 2, currentTime: 2 } })
        await api(base, 'POST', `/api/session/${session.id}/close`, { token: user, body: { timeListened: 2, currentTime: 3 } })
      }
    ],
    [
      episodes[0].id,
      async () => {
        const session = await api(base, 'POST', `/api/items/${podItem.id}/play/${episodes[0].id}`, { token: user, body: playBody })
        await api(base, 'POST', `/api/session/${session.id}/sync`, { token: user, body: { timeListened: 2, currentTime: 1 } })
        await api(base, 'POST', `/api/session/${session.id}/close`, { token: user, body: { timeListened: 2, currentTime: 2 } })
        // The sessions moved the progress; set the finished state the fixture documents.
        await api(base, 'PATCH', `/api/me/progress/${podItem.id}/${episodes[0].id}`, { token: user, body: { duration: episodes[0].duration, currentTime: episodes[0].duration, isFinished: true } })
      }
    ],
    [
      book1.media.id,
      async () => {
        await api(base, 'POST', '/api/session/local', {
          token: user,
          body: {
            id: 'play_local_contract_1', libraryItemId: book1.id, mediaType: 'book', currentTime: 4, timeListening: 4, startTime: 2, duration: book1.media.duration,
            startedAt: now - 5000, updatedAt: now, date: '2026-01-01', dayOfWeek: 'Thursday', displayTitle: 'Book 1', displayAuthor: 'Author One', deviceInfo
          }
        })
      }
    ]
  ]
  for (const [, step] of progressSteps.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) await step()

  // Bookmarks and the hidden progress.
  await api(base, 'POST', `/api/me/item/${solo.id}/bookmark`, { token: user, body: { time: 1, title: 'Bookmark One' } })
  await api(base, 'POST', `/api/me/item/${solo.id}/bookmark`, { token: user, body: { time: 2, title: 'Bookmark Two' } })
  const book1Progress = await api(base, 'GET', `/api/me/progress/${book1.id}`, { token: user })
  await api(base, 'GET', `/api/me/progress/${book1Progress.id}/remove-from-continue-listening`, { token: user })

  // Legacy refuses to create a collection without books, so create it with one and remove it again.
  const emptyCollection = await api(base, 'POST', '/api/collections', { token: root, body: { libraryId: bookLib, name: 'Empty Collection', description: 'Second contract fixture collection', books: [solo.id] } })
  await api(base, 'DELETE', `/api/collections/${emptyCollection.id}/book/${solo.id}`, { token: root })
  const adminToken = await login(base, 'admin')
  await api(base, 'POST', '/api/playlists', { token: adminToken, body: { libraryId: podLib, name: 'Podcast Playlist', items: [{ libraryItemId: podItem.id, episodeId: episodes[0].id }] } })

  // Never called by read cases: nothing listens on port 1.
  await api(base, 'POST', '/api/custom-metadata-providers', { token: root, body: { name: 'stub', url: 'http://127.0.0.1:1/', mediaType: 'book' } })
  await api(base, 'POST', '/api/notifications', {
    token: root,
    body: { eventName: 'onPodcastEpisodeDownloaded', urls: ['http://127.0.0.1:1/notify'], titleTemplate: 'New {{podcastTitle}} episode', bodyTemplate: '{{episodeTitle}}', type: 'info', enabled: true }
  })
  // The brief says 'adminAndUp'; legacy's EmailSettings.update accepts adminOrUp|userOrUp|guestOrUp|specificUsers and coerces anything else to adminOrUp.
  await api(base, 'POST', '/api/emails/ereader-devices', { token: root, body: { ereaderDevices: [{ name: 'Kindle', email: 'kindle@example.com', availabilityOption: 'adminOrUp' }] } })

  const users = (await api(base, 'GET', '/api/users', { token: root })).users.length
  const libraries = (await api(base, 'GET', '/api/libraries', { token: root })).libraries.length
  const items = (await api(base, 'GET', `/api/libraries/${bookLib}/items?limit=0`, { token: root })).total + 1
  return { counts: { users, libraries, items, podcastEpisodes: episodes.length } }
}

// ---------- main ----------

generateMedia()

if (!existsSync(LEGACY_ENTRY)) throw new Error(`${LEGACY_ENTRY} missing: run \`scripts/fetch-legacy.sh && cd legacy && npm ci && npm run build:server\``)

// Fixed (not random) names so rebuilds on one machine don't churn the paths legacy stores in the DB (e.g. serverSettings.backupPath).
const configDir = BUILD_ROOTS.config
const metadataDir = BUILD_ROOTS.metadata
const work = dirname(configDir)
rmSync(work, { recursive: true, force: true })
mkdirSync(configDir, { recursive: true })
mkdirSync(metadataDir)

// Only ever delete the fixed-name dirs under the build base (ours), never user paths.
rmSync(BUILD_ROOTS.media, { recursive: true, force: true })
cpSync(MEDIA, BUILD_ROOTS.media, { recursive: true })

// Serves the author image legacy downloads (legacy runs with the SSRF filter off for the build only).
const imageFile = join(work, 'author.jpg')
run([FFMPEG, '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0x996633:s=64x64', '-frames:v', '1', '-fflags', '+bitexact', imageFile])
const imageServer = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response(Bun.file(imageFile), { headers: { 'content-type': 'image/jpeg' } }) })
const authorImageUrl = `http://127.0.0.1:${imageServer.port}/author.jpg`

const port = await freePort()
const base = `http://127.0.0.1:${port}`
const legacy = Bun.spawn(['node', LEGACY_ENTRY], {
  cwd: join(REPO, 'legacy'),
  env: {
    ...process.env,
    NODE_ENV: 'production',
    SKIP_BINARIES_CHECK: '1',
    FFMPEG_PATH: FFMPEG,
    FFPROBE_PATH: FFPROBE,
    CONFIG_PATH: configDir,
    METADATA_PATH: metadataDir,
    PORT: String(port),
    HOST: '127.0.0.1',
    DISABLE_SSRF_REQUEST_FILTER: '1'
  },
  stdout: Bun.file(join(work, 'legacy.log')),
  stderr: Bun.file(join(work, 'legacy.log'))
})

let counts: Record<string, number>
try {
  await waitFor('legacy server to start', async () => (await fetch(`${base}/ping`)).ok)
  ;({ counts } = await buildViaLegacy(base, authorImageUrl))
} catch (e) {
  console.error(`legacy log: ${join(work, 'legacy.log')}`)
  legacy.kill('SIGKILL')
  imageServer.stop(true)
  throw e
}
imageServer.stop(true)

// SIGINT triggers legacy's graceful stop (closes the HTTP server) before exit.
legacy.kill('SIGINT')
await legacy.exited

rmSync(DATA, { recursive: true, force: true })
mkdirSync(join(DATA, 'config'), { recursive: true })
run(['sqlite3', join(configDir, 'absdatabase.sqlite'), `.backup '${join(DATA, 'config/absdatabase.sqlite')}'`])
// Logs/backups/tmp carry timestamps and temp paths; everything else (covers, items cache) is real fixture data.
cpSync(metadataDir, join(DATA, 'metadata'), { recursive: true, filter: (src) => !/\/(logs|backups|tmp)(\/|$)/.test(src.slice(metadataDir.length)) })
writeFileSync(join(DATA, 'build-roots.json'), JSON.stringify(BUILD_ROOTS, null, 2) + '\n')
writeFileSync(join(DATA, 'media-root.txt'), BUILD_ROOTS.media + '\n')
rmSync(work, { recursive: true, force: true })

console.log(`fixture built: users ${counts.users}, libraries ${counts.libraries}, items ${counts.items}, podcast episodes ${counts.podcastEpisodes}`)
console.log(`metadata entries: ${readdirSync(join(DATA, 'metadata')).join(', ') || '(none)'}`)

const sqlCount = (table: string): number => {
  const out = Bun.spawnSync(['sqlite3', join(DATA, 'config/absdatabase.sqlite'), `select count(*) from ${table}`])
  return Number(out.stdout.toString().trim())
}
const rows = Object.fromEntries(['playbackSessions', 'devices', 'customMetadataProviders', 'collections', 'playlists'].map((t) => [t, sqlCount(t)]))
const settingKeys = Bun.spawnSync(['sqlite3', join(DATA, 'config/absdatabase.sqlite'), 'select key from settings order by key']).stdout.toString().trim().split('\n')
console.log(`rows: ${JSON.stringify(rows)}; settings: ${settingKeys.join(', ')}`)
if (counts.users !== 6 || counts.libraries !== 2 || (counts.items ?? 0) < 4) throw new Error('unexpected fixture counts')
const progressOrder = (order: string) =>
  Bun.spawnSync(['sqlite3', join(DATA, 'config/absdatabase.sqlite'), `select p.mediaItemId from mediaProgresses p join users u on u.id = p.userId where u.username = 'user' order by ${order}`]).stdout.toString()
if (progressOrder('p.rowid') !== progressOrder('p.mediaItemId')) throw new Error("fixture user's mediaProgress rowid order must equal mediaItemId order (P2-R4)")
if ((rows.playbackSessions ?? 0) < 3 || rows.devices !== 1 || rows.customMetadataProviders !== 1 || rows.collections !== 2 || rows.playlists !== 2) throw new Error(`unexpected fixture rows: ${JSON.stringify(rows)}`)
const shortSessions = Bun.spawnSync(['sqlite3', join(DATA, 'config/absdatabase.sqlite'), 'select count(*) from playbackSessions where timeListening is null or timeListening <= 3']).stdout.toString().trim()
if (shortSessions !== '0') throw new Error(`${shortSessions} fixture session(s) of 3 s or less: legacy deletes them at startup (P2-R11)`)
for (const key of ['server-settings', 'notification-settings', 'email-settings']) if (!settingKeys.includes(key)) throw new Error(`settings row ${key} missing`)
