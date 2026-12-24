// The shipped image under load: `docker stop`, `docker kill` and full disks while the server works, the tags of m4b files, and the
// restore of a large database. Runs only with an image, here two checks at a time:
// CONTRACT_NEXT_IMAGE=<tag> bun test --concurrent --max-concurrency 2 test/p5-image-stop.test.ts
// Needs Docker and nothing else: the audio is made with the image's own ffmpeg, in named volumes that the test removes.
import { describe, expect, test } from 'bun:test'
import { io, type Socket } from 'socket.io-client'

const image = process.env.CONTRACT_NEXT_IMAGE ?? ''
const credentials = { username: 'root', password: 'image-check-only' }
/** `docker stop` kills after this time; the exit code is then 137. */
const STOP_LIMIT_MS = 10_000
const TEST_TIMEOUT_MS = 180_000
/** Unpacking them takes longer than the 2 s that a stop gives a client. */
const METADATA_FILES = 12_000

async function docker(...args: string[]): Promise<string> {
  const proc = Bun.spawn(['docker', ...args], { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' })
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  if (code !== 0) throw new Error(`docker ${args[0]} ${args[1]}: exit code ${code}\n${stderr}`)
  return stdout
}

async function until<T>(what: string, check: () => Promise<T | false | null | undefined>, timeoutMs = 60_000): Promise<T> {
  for (const end = Date.now() + timeoutMs; Date.now() < end; await Bun.sleep(50)) {
    const value = await check()
    if (value) return value
  }
  throw new Error(`not within ${timeoutMs / 1000} s: ${what}`)
}

/** Path to sha256. */
type Files = Record<string, string>
const hashes = (files: Files) => Object.values(files).sort()
/** What a scan can see: it ignores dot files. */
const visible = (files: Files): Files => Object.fromEntries(Object.entries(files).filter(([path]) => !path.split('/').some((part) => part.startsWith('.'))))

interface Options {
  /** Shell script that fills `/media` before the first start. */
  media?: string
  /** Mounted as a tmpfs of this size (its content is gone after a stop) instead of a volume. */
  small?: { path: '/media' | '/metadata'; size: string }
  env?: Record<string, string>
}

/** One container of the image with its volumes, and an admin session in it. */
class ImageServer {
  readonly name = `abs-p5-stop-${crypto.randomUUID().slice(0, 8)}`
  private url = ''
  private token = ''
  private startedAt = ''
  private socket: Socket | null = null
  /** Every `task_finished` event since the last start. */
  finishedTasks: any[] = []

  static async create(options: Options = {}): Promise<ImageServer> {
    const server = new ImageServer()
    try {
      await server.setUp(options)
      return server
    } catch (error) {
      await server[Symbol.asyncDispose]()
      throw error
    }
  }

  private async setUp({ media, small, env = {} }: Options): Promise<void> {
    const mounts = ['/config', '/metadata', '/media'].flatMap((path) => (small?.path === path ? ['--tmpfs', `${path}:size=${small.size}`] : ['-v', `${this.name}${path.replace('/', '-')}:${path}`]))
    const variables = Object.entries(env).flatMap(([key, value]) => ['-e', `${key}=${value}`])
    await docker('create', '--name', this.name, '-p', '127.0.0.1::80', ...mounts, ...variables, image)
    if (media && small?.path !== '/media') await this.offline(media)
    await this.start()
    await this.request('/init', 'POST', { newRoot: credentials })
    await this.login()
    if (media && small?.path === '/media') await this.exec(media)
  }

  /** Removes the container and its volumes. */
  async [Symbol.asyncDispose](): Promise<void> {
    this.socket?.disconnect()
    await docker('rm', '-f', this.name).catch(() => {})
    await docker('volume', 'rm', '-f', ...['config', 'metadata', 'media'].map((volume) => `${this.name}-${volume}`)).catch(() => {})
  }

  /** Starts the container, waits until it is healthy, and logs in when there is a user. */
  async start(): Promise<void> {
    await docker('start', this.name)
    const state = JSON.parse(await docker('inspect', '-f', '{{json .State}}', this.name))
    this.startedAt = state.StartedAt
    const port = (await docker('port', this.name, '80/tcp')).split('\n')[0]!.split(':').at(-1)
    this.url = `http://127.0.0.1:${port}/audiobookshelf`
    await until('the health check answers', () => this.healthy())
    const status = await this.request('/status')
    if (status.isInit) await this.login()
  }

  healthy(): Promise<boolean> {
    return fetch(`${this.url}/healthcheck`, { signal: AbortSignal.timeout(60_000) }).then(
      (res) => res.ok,
      () => false
    )
  }

  private async login(): Promise<void> {
    this.token = (await this.request('/login', 'POST', credentials)).user.accessToken
    this.finishedTasks = []
    this.socket?.disconnect()
    const { origin, pathname } = new URL(this.url)
    const socket = io(origin, { path: `${pathname}/socket.io`, forceNew: true, reconnection: false, transports: ['websocket'] })
    this.socket = socket
    socket.on('task_finished', (task) => this.finishedTasks.push(task))
    socket.on('connect', () => socket.emit('auth', this.token))
    await new Promise<void>((resolve, reject) => {
      socket.once('init', () => resolve())
      socket.once('connect_error', reject)
    })
  }

  /** `docker stop` (with its default 10 s) or `docker kill`, with the checks of the exit code and the time. */
  async end(how: 'stop' | 'kill'): Promise<void> {
    const begin = performance.now()
    await docker(how, this.name)
    const ms = Math.round(performance.now() - begin)
    const { ExitCode } = JSON.parse(await docker('inspect', '-f', '{{json .State}}', this.name))
    if (how === 'stop') {
      if (ExitCode !== 0) throw new Error(`docker stop: exit code ${ExitCode} after ${ms} ms\n${await this.log()}`)
      expect(ms).toBeLessThan(STOP_LIMIT_MS)
      console.log(`docker stop: exit code 0 in ${ms} ms`)
    } else expect(ExitCode).toBe(137)
  }

  /** The next start: healthy, and nothing to complain about. */
  async startsClean(): Promise<void> {
    await this.start()
    expect(await this.errors()).toEqual([])
  }

  /** The log since the last start. */
  async log(): Promise<string> {
    const proc = Bun.spawn(['docker', 'logs', '--since', this.startedAt, this.name], { stdout: 'pipe', stderr: 'pipe' })
    return (await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])).join('\n')
  }

  async errors(): Promise<string[]> {
    return (await this.log()).split('\n').filter((line) => /\b(ERROR|FATAL)\b/.test(line))
  }

  async raw(path: string, method = 'GET', body?: unknown): Promise<Response> {
    const headers: Record<string, string> = { ...(this.token && { authorization: `Bearer ${this.token}` }), ...(body !== undefined && { 'content-type': 'application/json' }) }
    const res = await fetch(this.url + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(120_000) })
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`)
    return res
  }

  upload = (form: FormData): Promise<Response> => fetch(`${this.url}/api/upload`, { method: 'POST', headers: { authorization: `Bearer ${this.token}` }, body: form })

  async request(path: string, method = 'GET', body?: unknown): Promise<any> {
    const text = await (await this.raw(path, method, body)).text()
    try {
      return JSON.parse(text)
    } catch {
      return text // `OK`
    }
  }

  /** Runs in the running server's container. */
  exec(script: string): Promise<string> {
    return docker('exec', this.name, 'sh', '-ec', script)
  }

  /** Runs in a container of its own on the volumes, also while the server is stopped. */
  offline(script: string): Promise<string> {
    return docker('run', '--rm', '--name', `${this.name}-helper`, '--volumes-from', this.name, '--entrypoint', 'sh', image, '-ec', script)
  }

  async files(folder: string, where: 'exec' | 'offline' = 'offline'): Promise<Files> {
    const out = await this[where](`[ ! -d '${folder}' ] || find '${folder}' -type f -exec sha256sum {} +`)
    return Object.fromEntries(
      out
        .split('\n')
        .filter(Boolean)
        .map((line) => [line.slice(66 + folder.length + 1), line.slice(0, 64)])
    )
  }

  async addLibrary(mediaType: 'book' | 'podcast', fullPath: string): Promise<any> {
    return this.request('/api/libraries', 'POST', { name: mediaType, mediaType, folders: [{ fullPath }] })
  }

  startScan(libraryId: string): Promise<void> {
    return this.request(`/api/libraries/${libraryId}/scan`, 'POST')
  }

  itemCount = async (libraryId: string): Promise<number> => (await this.request(`/api/libraries/${libraryId}/items?limit=1`)).total

  /** Scans to the end and answers the library's items. */
  async scan(libraryId: string): Promise<any[]> {
    const before = this.finishedTasks.length
    await this.startScan(libraryId)
    const task = await until('the scan ends', async () => this.finishedTasks.slice(before).find((t) => t.action === 'library-scan'))
    expect(task.isFailed).toBe(false)
    return (await this.request(`/api/libraries/${libraryId}/items`)).results
  }

  item = (id: string): Promise<any> => this.request(`/api/items/${id}?expanded=1`)

  /** Starts an encode or embed. */
  async tool(itemId: string, tool: string): Promise<void> {
    this.finishedTasks = []
    await this.request(`/api/tools/item/${itemId}/${tool}`, 'POST')
  }

  finished = (action: string): Promise<any> => until(`${action} ends`, async () => this.finishedTasks.find((t) => t.action === action), 120_000)
}

/** `count` files of `seconds` each, all different, in one book folder. */
const book = (folder: string, count: number, seconds: number, ext: string, options = '') => `
  mkdir -p '${folder}'
  for i in $(seq -w 1 ${count}); do
    ffmpeg -v error -f lavfi -i "sine=frequency=$((200 + 1$i)):duration=${seconds}" ${options} -metadata track=$i '${folder}/'$i.${ext}
  done`
/** Three FLAC tracks, 15 minutes: seconds of work for the encoder, and always transcoded for a player. */
const LONG_BOOK = book('/media/books/Long Book', 3, 300, 'flac')

/** Leaves about `kb` free on the small volume. */
const fillUp = (path: string, kb: number) => `dd if=/dev/zero of=${path}/filler bs=64k 2>/dev/null || true; truncate -s $(($(stat -c %s ${path}/filler) - ${kb} * 1024)) ${path}/filler`

describe.skipIf(!image)('the image is stopped while it works', () => {
  test(
    'docker stop during a library scan of 300 files',
    async () => {
      await using server = await ImageServer.create({
        media: `ffmpeg -v error -f lavfi -i sine=duration=1 -b:a 32k /tmp/a.mp3
          for i in $(seq 1 300); do d="/media/books/Author $((i % 20))/Book $i"; mkdir -p "$d"; { cat /tmp/a.mp3; echo $i; } > "$d/01.mp3"; done`
      })
      const originals = await server.files('/media')
      expect(Object.keys(originals)).toHaveLength(300)
      const { id } = await server.addLibrary('book', '/media/books')
      await server.startScan(id)
      await until('the scan is under way', async () => (await server.itemCount(id)) >= 10)
      await server.end('stop')
      expect(await server.files('/media')).toEqual(originals)

      await server.startsClean()
      expect(await server.itemCount(id)).toBeWithin(10, 300) // 300 means the stop came too late to test anything
      const items = await server.scan(id)
      expect(new Set(items.map((item) => item.path)).size).toBe(300)
      expect(items).toHaveLength(300)
      expect(items.filter((item) => item.isMissing || item.isInvalid || !(item.media.duration > 0))).toEqual([])
      expect(await server.errors()).toEqual([])
      expect(await server.files('/media')).toEqual(originals)
    },
    TEST_TIMEOUT_MS
  )

  test.each(['stop', 'kill'] as const)(
    'docker %s during an episode download',
    async (how) => {
      await using server = await ImageServer.create({
        media: `mkdir -p /media/podcasts/Show; ffmpeg -v error -f lavfi -i sine=duration=120 -b:a 64k -write_xing 0 /media/episode.mp3
          ffmpeg -v error -f lavfi -i sine=duration=2 '/media/podcasts/Show/Old Episode.mp3'`,
        env: { SSRF_REQUEST_FILTER_WHITELIST: '127.0.0.1' }
      })
      // The podcast host, inside the container: half of the file at once, the rest at a trickle.
      const serve = (slow: boolean) =>
        docker(
          'exec', '-d', '-e', `SLOW=${slow ? 1 : ''}`, server.name, 'bun', '-e',
          `const bytes = await Bun.file('/media/episode.mp3').bytes()
           Bun.serve({ port: 8000, hostname: '127.0.0.1', idleTimeout: 0, fetch: () => {
             if (!process.env.SLOW) return new Response(bytes)
             let at = bytes.length / 2
             return new Response(new ReadableStream({
               start: (out) => out.enqueue(bytes.slice(0, at)),
               async pull(out) { await Bun.sleep(200); out.enqueue(bytes.slice(at, (at += 500))) }
             }), { headers: { 'content-type': 'audio/mpeg' } })
           } })`
        )
      const originals = await server.files('/media/podcasts')
      const library = await server.addLibrary('podcast', '/media/podcasts')
      const [podcast] = await server.scan(library.id)
      const episodes = async () => (await server.item(podcast.id)).media.episodes.map((episode: any) => episode.audioFile.metadata.filename).sort()
      const download = () => server.request(`/api/podcasts/${podcast.id}/download-episodes`, 'POST', [{ title: 'New Episode', enclosure: { url: 'http://127.0.0.1:8000/episode.mp3', type: 'audio/mpeg' } }])

      await serve(true)
      await until('the stub listens', () => server.exec('nc -z 127.0.0.1 8000').then(() => true, () => false))
      await download()
      await until('a part of the episode is on the disk', () => server.exec(`find /media/podcasts -name '.*' -size +100k | grep .`).then(() => true, () => false))
      await server.end(how)
      const left = await server.files('/media/podcasts')
      expect(how === 'stop' ? left : visible(left)).toEqual(originals)

      await server.startsClean()
      await server.scan(library.id)
      expect(await episodes()).toEqual(['Old Episode.mp3'])

      await serve(false)
      await until('the stub listens', () => server.exec('nc -z 127.0.0.1 8000').then(() => true, () => false))
      await download()
      await until('the episode is there', async () => (await episodes()).length === 2)
      expect(await episodes()).toEqual(['New Episode.mp3', 'Old Episode.mp3'])
      const after = await server.files('/media/podcasts')
      expect(Object.keys(after).sort()).toEqual(['Show/New Episode.mp3', 'Show/Old Episode.mp3']) // the part that a kill left is gone too
      expect(after).toMatchObject(originals)
      const seconds = await server.exec(`ffprobe -v error -show_entries format=duration -of csv=p=0 '/media/podcasts/Show/New Episode.mp3'`)
      expect(Number(seconds)).toBeCloseTo(120, 0)
      expect(await server.errors()).toEqual([])
    },
    TEST_TIMEOUT_MS
  )

  test.each(['stop', 'kill'] as const)(
    'docker %s during an m4b encode',
    async (how) => {
      await using server = await ImageServer.create({ media: LONG_BOOK })
      const originals = await server.files('/media')
      const library = await server.addLibrary('book', '/media/books')
      const [{ id }] = await server.scan(library.id)
      const cache = `/metadata/cache/items/${id}`
      await server.tool(id, 'encode-m4b')
      await until('the encoder writes', () => server.exec(`find ${cache} -name '*.m4b' -size +50k | grep .`).then(() => true, () => false))
      await server.end(how)
      expect(await server.files('/media')).toEqual(originals)
      if (how === 'stop') expect(await server.files(cache)).toEqual({})

      await server.startsClean()
      const [again] = await server.scan(library.id)
      expect(again).toMatchObject({ id, isMissing: false, isInvalid: false, media: { numTracks: 3 } })
      await server.tool(id, 'encode-m4b')
      expect(await server.finished('encode-m4b')).toMatchObject({ isFailed: false })
      expect(Object.keys(await server.files('/media'))).toEqual(['books/Long Book/Long Book.m4b'])
      expect(hashes(await server.files(cache))).toEqual(expect.arrayContaining(hashes(originals)))
      const seconds = await server.exec(`ffprobe -v error -show_entries format=duration -of csv=p=0 '/media/books/Long Book/Long Book.m4b'`)
      expect(Number(seconds)).toBeCloseTo(900, 0)
      expect(await server.errors()).toEqual([])
    },
    TEST_TIMEOUT_MS
  )

  test.each(['stop', 'kill'] as const)(
    'docker %s while an encode moves the originals to the item cache',
    async (how) => {
      const folder = '/media/books/Many Tracks'
      await using server = await ImageServer.create({ media: book(folder, 300, 1, 'wav', '-ar 44100 -ac 2') })
      const originals = await server.files('/media')
      const library = await server.addLibrary('book', '/media/books')
      const [{ id }] = await server.scan(library.id)
      await server.tool(id, 'encode-m4b')
      // The first track goes last, so at most 291 of 300 are left here. For the kill, the server is frozen the moment the move is seen: `docker kill` can take longer than the rest of the move.
      const freeze = how === 'kill' ? '; pkill -STOP -P 1' : ''
      await server.exec(`i=0; while [ -e '${folder}/010.wav' ]; do sleep 0.01; i=$((i + 1)); [ $i -lt 6000 ] || exit 1; done${freeze}`)
      await server.end(how)

      const left = await server.files('/media')
      const cached = await server.files(`/metadata/cache/items/${id}`)
      const kept = new Set([...hashes(left), ...hashes(cached)])
      expect(Object.entries(originals).filter(([, sha256]) => !kept.has(sha256))).toEqual([])
      const m4b = 'books/Many Tracks/Many Tracks.m4b'
      const tracksLeft = Object.keys(left).filter((path) => path.endsWith('.wav')).length
      console.log(`docker ${how} during the move: ${tracksLeft} of 300 tracks still in the library`)
      // Nothing cut off that a scan would take for a track: only originals, or the finished m4b.
      const others = Object.entries(visible(left)).filter(([, sha256]) => !hashes(originals).includes(sha256))
      if (how === 'kill') {
        expect(tracksLeft).toBeWithin(1, 299) // else the kill came too late or too early to test anything
        expect(others).toEqual([])
      } else if (tracksLeft) {
        // The move did not fit into the 4 s it gets.
        expect(others).toEqual([])
      } else {
        expect(Object.keys(left)).toEqual([m4b])
        const seconds = await server.offline(`ffprobe -v error -show_entries format=duration -of csv=p=0 '/media/${m4b}'`)
        expect(Number(seconds)).toBeCloseTo(300, 0)
      }

      await server.startsClean()
      await server.scan(library.id)
      expect(await server.item(id)).toMatchObject({ isMissing: false, isInvalid: false })
      expect(Object.keys(await server.files(`/metadata/cache/items/${id}`)).filter((name) => name.endsWith('.partial'))).toEqual([])
    },
    TEST_TIMEOUT_MS
  )

  test(
    'docker stop with an open transcode stream',
    async () => {
      await using server = await ImageServer.create({ media: LONG_BOOK })
      const originals = await server.files('/media')
      const library = await server.addLibrary('book', '/media/books')
      const [{ id }] = await server.scan(library.id)
      const play = async () => {
        const session = await server.request(`/api/items/${id}/play`, 'POST', { forceTranscode: true, supportedMimeTypes: [], deviceInfo: { deviceId: 'image-check' } })
        const url = session.audioTracks[0].contentUrl.replace(/^\/audiobookshelf/, '')
        expect(await server.request(url)).toStartWith('#EXTM3U')
        const segment = await until('the first segment', () => server.raw(url.replace('output.m3u8', 'output-0.ts')).catch(() => null))
        expect((await segment.arrayBuffer()).byteLength).toBeGreaterThan(1000)
        return session.id as string
      }
      const first = await play()
      await server.exec('pgrep ffmpeg') // still transcoding
      await server.end('stop')
      expect(await server.files('/media')).toEqual(originals)

      await server.startsClean()
      expect(await server.files(`/metadata/streams/${first}`)).toEqual({})
      await play()
      expect(await server.errors()).toEqual([])
    },
    TEST_TIMEOUT_MS
  )

  test.each(['stop', 'kill'] as const)(
    'docker %s while an upload is copied into the library',
    async (how) => {
      await using server = await ImageServer.create({ media: 'mkdir -p /media/books', small: { path: '/metadata', size: '1g' } })
      const library = await server.addLibrary('book', '/media/books')
      // The upload arrives in /metadata: on a tmpfs, because Docker's own disk may copy between two volumes in no time.
      const file = new Uint8Array(400 * 1024 * 1024)
      const names = ['1.mp3', '2.mp3']
      const form = new FormData()
      for (const [key, value] of Object.entries({ library: library.id, folder: library.folders[0].id, title: 'Uploaded' })) form.append(key, value)
      names.forEach((name, i) => form.append(String(i), new File([file], name)))
      const answer = server.upload(form).then((res) => res.status, () => 'none')
      await server.exec('i=0; until find /media/books -type f -size +0 | grep -q .; do sleep 0.01; i=$((i + 1)); [ $i -lt 6000 ]; done')
      await server.end(how)

      const left = visible(await server.files('/media/books'))
      const sha256 = new Bun.CryptoHasher('sha256').update(file).digest('hex')
      const complete = Object.fromEntries(names.map((name) => [`Uploaded/${name}`, sha256]))
      if (how === 'stop') {
        expect(await answer).toBe(200)
        expect(left).toEqual(complete)
      } else {
        console.log(`docker kill during the upload: ${Object.keys(left).length} of 2 files visible`)
        expect([{}, complete]).toContainEqual(left)
      }
      await server.startsClean()
    },
    TEST_TIMEOUT_MS
  )

  test(
    'docker stop during a restore, while the metadata files are unpacked',
    async () => {
      await using server = await ImageServer.create({ media: book('/media/books/One', 1, 2, 'mp3') })
      const library = await server.addLibrary('book', '/media/books')
      const [{ id }] = await server.scan(library.id)
      const folder = `/metadata/items/${id}`
      const count = async () => Number(await server.offline(`find ${folder} -type f | wc -l`))
      await server.exec(`mkdir -p ${folder}; cd ${folder}; seq 1 ${METADATA_FILES} | split -l 1 -a 4 - file`)
      const files = await count()
      expect(files).toBeGreaterThanOrEqual(METADATA_FILES)
      const { backups } = await server.request('/api/backups', 'POST')
      await server.exec(`find ${folder} -type f -name 'file*' -delete`)

      const answer = server.request(`/api/backups/${backups[0].id}/apply`).then(() => 'restored', String)
      await until('the restore unpacks', () => server.exec(`find ${folder} -name 'file*' | grep -q .`).then(() => true, () => false))
      await server.end('stop')
      expect(await answer).toBe('restored')
      expect(await count()).toBe(files)
      await server.startsClean()
    },
    TEST_TIMEOUT_MS
  )

  test(
    'docker stop while a client reads a file slowly',
    async () => {
      await using server = await ImageServer.create({ media: book('/media/books/Big', 1, 300, 'wav', '-ar 44100 -ac 2') })
      const library = await server.addLibrary('book', '/media/books')
      const [{ id }] = await server.scan(library.id)
      const [{ ino }] = (await server.item(id)).media.audioFiles
      const reader = (await server.raw(`/api/items/${id}/file/${ino}/download`)).body!.getReader()
      expect((await reader.read()).value!.length).toBeGreaterThan(0) // 50 MB, and never read again
      await server.end('stop')
      await reader.cancel().catch(() => {})
      await server.startsClean()
    },
    TEST_TIMEOUT_MS
  )
})

describe.skipIf(!image)('the image and a full disk', () => {
  const FULL = /No space left on device|ENOSPC/

  test(
    'a full /metadata: embed and encode fail with the reason in the log, the originals stay',
    async () => {
      await using server = await ImageServer.create({ media: LONG_BOOK, small: { path: '/metadata', size: '40m' } })
      const originals = await server.files('/media')
      const library = await server.addLibrary('book', '/media/books')
      const [{ id }] = await server.scan(library.id)
      await server.exec(fillUp('/metadata', 256))

      await server.tool(id, 'embed-metadata?backup=1')
      expect(await server.finished('embed-metadata')).toMatchObject({ isFailed: true, error: 'Failed to backup audio file "1.flac"' })
      expect(await server.log()).toMatch(FULL)
      expect(await server.files('/media', 'exec')).toEqual(originals)

      const before = (await server.log()).length
      await server.tool(id, 'encode-m4b')
      expect(await server.finished('encode-m4b')).toMatchObject({ isFailed: true, error: 'Failed to merge audio files' })
      expect((await server.log()).slice(before)).toMatch(FULL)
      expect(await server.files('/media', 'exec')).toEqual(originals)
      expect(Object.keys(await server.files(`/metadata/cache/items/${id}`, 'exec')).filter((name) => name !== 'ffmetadata.txt')).toEqual([])

      // Room again: the same jobs work.
      await server.exec('truncate -s 0 /metadata/filler')
      await server.tool(id, 'encode-m4b')
      expect(await server.finished('encode-m4b')).toMatchObject({ isFailed: false })
    },
    TEST_TIMEOUT_MS
  )

  test(
    'a full library: embed and encode fail with the reason in the log, the originals stay',
    async () => {
      // Smaller than the m4b made of them, so the encode does not fit either once they have left the library.
      await using server = await ImageServer.create({ media: book('/media/books/Small Tracks', 3, 300, 'mp3', '-b:a 8k -ar 8000'), small: { path: '/media', size: '20m' } })
      const originals = await server.files('/media/books', 'exec')
      const library = await server.addLibrary('book', '/media/books')
      const [{ id }] = await server.scan(library.id)
      await server.exec(fillUp('/media', 64))

      await server.tool(id, 'embed-metadata')
      expect(await server.finished('embed-metadata')).toMatchObject({ isFailed: true, error: 'Failed to embed metadata in file "1.mp3"' })
      expect(await server.log()).toMatch(FULL)
      expect(await server.files('/media/books', 'exec')).toEqual(originals)

      const before = (await server.log()).length
      await server.tool(id, 'encode-m4b')
      expect(await server.finished('encode-m4b')).toMatchObject({ isFailed: true, error: 'Failed to move m4b file' })
      expect((await server.log()).slice(before)).toMatch(FULL)
      const left = await server.files('/media/books', 'exec')
      const cached = await server.files(`/metadata/cache/items/${id}`, 'exec')
      expect(hashes(cached)).toEqual(expect.arrayContaining(hashes(originals)))
      // Nothing cut off that a scan would take for a track, and no hidden rest either.
      expect(left).toEqual({ 'Small Tracks/1.mp3': originals['Small Tracks/1.mp3']! })
    },
    TEST_TIMEOUT_MS
  )
})

test.skipIf(!image)(
  'the series and advisory atoms of an m4b are read (upstream #5670, #5250)',
  async () => {
    // ffmpeg writes none of these atoms: write others of the same kind and rename them.
    await using server = await ImageServer.create({
      media: `mkdir -p '/media/books/Tagged'; cd '/media/books/Tagged'
        ffmpeg -v error -f lavfi -i sine=duration=2 -metadata title=Tagged -metadata hd_video=1 -metadata composer=Galaktogon -metadata grouping=3 -f mp4 book.m4b
        bun -e "const b = require('fs').readFileSync('book.m4b')
          for (const [from, to] of [['hdvd', 'rtng'], ['\\xa9wrt', 'mvnm'], ['\\xa9grp', 'mvin']]) {
            const at = b.indexOf(from, 0, 'latin1'); if (at < 0) throw new Error('no atom ' + to); b.write(to, at, 'latin1')
          }
          require('fs').writeFileSync('book.m4b', b)"`
    })
    const library = await server.addLibrary('book', '/media/books')
    const [{ id }] = await server.scan(library.id)
    expect((await server.item(id)).media).toMatchObject({
      metadata: { title: 'Tagged', explicit: true, series: [{ name: 'Galaktogon', sequence: '3' }] },
      audioFiles: [{ metaTags: { tagSeries: 'Galaktogon', tagSeriesPart: '3', tagItunesAdvisory: '1' } }]
    })
  },
  TEST_TIMEOUT_MS
)

test.skipIf(!image)(
  'the restore of a large database (20,000 books, 200,000 progress rows)',
  async () => {
    await using server = await ImageServer.create({ media: book('/media/books/One', 1, 2, 'mp3') })
    const library = await server.addLibrary('book', '/media/books')
    const [{ id }] = await server.scan(library.id)
    await server.request(`/api/me/progress/${id}`, 'PATCH', { duration: 2, currentTime: 1, progress: 0.5 })
    await server.end('stop')
    // Copies of the one book and the one progress row, at ten users.
    const megabytes = Number(
      await server.offline(`cat > /tmp/fill.ts <<'JS'
        import { Database } from 'bun:sqlite'
        const db = new Database('/config/absdatabase.sqlite')
        const uuid = "lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))"
        const copy = (table, from, changes) => {
          const columns = db.query('PRAGMA table_info(' + table + ')').all().map((c) => c.name)
          db.run('INSERT INTO ' + table + ' (' + columns.map((c) => '"' + c + '"') + ') SELECT ' + columns.map((c) => changes[c] ?? 'r."' + c + '"') + ' FROM ' + from)
        }
        db.transaction(() => {
          db.run('CREATE TEMP TABLE n AS WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < 19999) SELECT n, ' + uuid + ' AS book FROM c')
          copy('users', '(SELECT * FROM users) r, (SELECT n FROM n WHERE n < 10) n', { id: uuid, username: "'user' || n.n", type: "'user'" })
          copy('books', '(SELECT * FROM books) r, n', { id: 'n.book', title: "'Book ' || n.n", description: 'hex(randomblob(460))' })
          copy('libraryItems', '(SELECT * FROM libraryItems) r, n', { id: uuid, ino: "'x' || n.n", mediaId: 'n.book', path: "r.path || ' ' || n.n", relPath: "r.relPath || ' ' || n.n", title: "'Book ' || n.n" })
          copy('mediaProgresses', '(SELECT * FROM mediaProgresses) r, users u, books b', { id: uuid, userId: 'u.id', mediaItemId: 'b.id' })
        })()
        db.run('PRAGMA wal_checkpoint(TRUNCATE)')
        db.close()
        console.log(Math.round(Bun.file('/config/absdatabase.sqlite').size / 1e6))
JS
        bun /tmp/fill.ts`)
    )
    expect(megabytes).toBeWithin(160, 200)

    await server.startsClean()
    expect(await server.itemCount(library.id)).toBe(20_000)
    const { backups } = await server.request('/api/backups', 'POST')
    await server.request(`/api/items/${id}/media`, 'PATCH', { metadata: { title: 'Changed after the backup' } })

    let answers = 0
    let longestMs = 0
    let done = false
    const watch = (async () => {
      while (!done) {
        const begin = performance.now()
        if (await server.healthy()) answers++
        longestMs = Math.max(longestMs, performance.now() - begin)
        await Bun.sleep(50)
      }
    })()
    const begin = performance.now()
    await server.request(`/api/backups/${backups[0].id}/apply`)
    const seconds = (performance.now() - begin) / 1000
    done = true
    await watch
    console.log(`restore of ${megabytes} MB: ${seconds.toFixed(1)} s, health check at most ${(longestMs / 1000).toFixed(1)} s without an answer`)
    expect(answers).toBeGreaterThan(0)
    expect(await server.healthy()).toBe(true)
    expect((await server.item(id)).media.metadata.title).not.toBe('Changed after the backup')
    expect(await server.itemCount(library.id)).toBe(20_000)
    expect(await server.errors()).toEqual([])
    await server.end('stop')
    const rows = await server.offline(`bun -e "const { Database } = require('bun:sqlite'); console.log(new Database('/config/absdatabase.sqlite').query('SELECT count(*) AS n FROM mediaProgresses').get().n)"`)
    expect(Number(rows)).toBeGreaterThanOrEqual(200_000)
  },
  TEST_TIMEOUT_MS
)
