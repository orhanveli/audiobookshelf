// Captures what legacy writes when it scans a book library and a podcast library twice; `test/scanner/{book,podcast}-scanner.test.ts` compare
// the port with it. Never edit legacy-scan-{books,podcasts}.json by hand; regenerate them (needs `scripts/fetch-legacy.sh && cd legacy && npm ci && npm run build:server` first):
//
//   FFMPEG_PATH=/abs/ffmpeg FFPROBE_PATH=/abs/ffprobe NUSQLITE3_PATH=/abs/libnusqlite3.<so|dylib> \
//   bun server/test/fixtures/scanner/capture-legacy-scan.ts
//
// It starts legacy on a temporary copy of the contract fixture, adds a library on `buildBooks`, scans it, applies `changeBooks` and
// scans again. After each scan: the rows, each item's metadata.json, and the scanner's own events (`SCAN_EVENTS`). Then the same for
// `buildPodcasts` and `changePodcasts`; between the scans the user plays and lists episodes that the second scan removes.
import { Database } from 'bun:sqlite'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { io } from 'socket.io-client'
import { loginActors } from '../../../../contract/src/run'
import { startServers } from '../../../../contract/src/servers'
import { buildBooks, buildPodcasts, changeBooks, changePodcasts, PLAYED_EPISODES, PLAYLIST_EVENTS, PLAYLISTS, SCAN_EVENTS, ScanReader } from './scan-library'

const { legacy, stop } = await startServers({ only: 'legacy', area: 'capture-scan' })
try {
  const { root } = await loginActors(legacy, new Set(['root']))
  const post = async (path: string, body: object = {}, method = 'POST') => {
    const res = await fetch(`${legacy.baseUrl}${path}`, { method, headers: { authorization: `Bearer ${root}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    if (res.status !== 200) throw new Error(`${path}: ${res.status} ${await res.text()}`)
    return res
  }
  const url = new URL(legacy.baseUrl)
  const socket = io(url.origin, { path: `${url.pathname}/socket.io`, transports: ['websocket'] })
  let events: Array<{ event: string; data: unknown }> = []
  let onScanned = () => {}
  socket.onAny((event: string, data: { action?: string }) => {
    if ([...SCAN_EVENTS, ...PLAYLIST_EVENTS].includes(event)) events.push({ event, data })
    if (event === 'task_finished' && data.action === 'library-scan') onScanned()
  })
  await new Promise<void>((resolve) => {
    socket.on('connect', () => socket.emit('auth', root))
    socket.on('init', () => resolve())
  })

  const db = new Database(join(legacy.configDir, 'absdatabase.sqlite'), { readonly: true })
  const addLibrary = async (name: string, mediaType: 'book' | 'podcast', dir: string) => {
    // The watcher is off: only the two scans below touch the library.
    const library = (await (await post('/api/libraries', { name, mediaType, folders: [{ fullPath: dir }], settings: { disableWatcher: true } })).json()) as { id: string }
    const scan = async () => {
      events = []
      const scanned = new Promise<void>((resolve) => (onScanned = resolve))
      await post(`/api/libraries/${library.id}/scan`)
      await scanned
    }
    return { id: library.id, scan, reader: new ScanReader(db, library.id, legacy.metadataDir, dir) }
  }
  const save = (name: string, captured: object) => writeFileSync(join(import.meta.dir, name), JSON.stringify(captured, null, 2) + '\n')

  const booksDir = join(legacy.mediaDir, 'scan-books')
  await buildBooks(booksDir)
  const books = await addLibrary('Scan Books', 'book', booksDir)
  const scanBooks = async () => {
    await books.scan()
    return { rows: books.reader.read(), events: books.reader.events(events) }
  }
  const added = await scanBooks()
  changeBooks(booksDir)
  save('legacy-scan-books.json', { added, updated: await scanBooks() })

  const podcastsDir = join(legacy.mediaDir, 'scan-podcasts')
  buildPodcasts(podcastsDir)
  const podcasts = await addLibrary('Scan Podcasts', 'podcast', podcastsDir)
  const scanPodcasts = async () => {
    await podcasts.scan()
    return { rows: podcasts.reader.readPodcasts(), events: events.map(({ event }) => event) }
  }
  const addedPodcasts = await scanPodcasts()
  const episodes = db
    .query<{ libraryItemId: string; episodeId: string; title: string }, [string]>('SELECT li.id AS libraryItemId, e.id AS episodeId, e.title FROM podcastEpisodes e JOIN libraryItems li ON li.mediaId = e.podcastId WHERE li.libraryId = ?')
    .all(podcasts.id)
  const listed = PLAYED_EPISODES.map((title) => episodes.find((episode) => episode.title === title)!)
  for (const { libraryItemId, episodeId } of listed) await post(`/api/me/progress/${libraryItemId}/${episodeId}`, { currentTime: 1, duration: 2 }, 'PATCH')
  for (const [name, titles] of Object.entries(PLAYLISTS)) {
    const items = listed.filter(({ title }) => titles.includes(title)).map(({ libraryItemId, episodeId }) => ({ libraryItemId, episodeId }))
    await post('/api/playlists', { name, libraryId: podcasts.id, items })
  }
  changePodcasts(podcastsDir)
  save('legacy-scan-podcasts.json', { added: addedPodcasts, updated: await scanPodcasts() })
  db.close()
  socket.disconnect()
} finally {
  await stop()
}
