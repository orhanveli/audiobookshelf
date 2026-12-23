// Captures what legacy writes when it scans a book library twice; `test/scanner/book-scanner.test.ts` compares the port with it.
// Never edit legacy-scan-books.json by hand; regenerate it (needs `cd legacy && npm ci && npm run build:server` first):
//
//   FFMPEG_PATH=/abs/ffmpeg FFPROBE_PATH=/abs/ffprobe NUSQLITE3_PATH=/abs/libnusqlite3.<so|dylib> \
//   bun server/test/fixtures/scanner/capture-legacy-scan.ts
//
// It starts legacy on a temporary copy of the contract fixture, adds a library on `buildBooks`, scans it, applies `changeBooks` and
// scans again. After each scan: the rows, each item's metadata.json, and the scanner's own events (`SCAN_EVENTS`).
import { Database } from 'bun:sqlite'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { io } from 'socket.io-client'
import { loginActors } from '../../../../contract/src/run'
import { startServers } from '../../../../contract/src/servers'
import { buildBooks, changeBooks, SCAN_EVENTS, ScanReader } from './scan-library'

const { legacy, stop } = await startServers({ only: 'legacy', area: 'capture-scan' })
try {
  const { root } = await loginActors(legacy, new Set(['root']))
  const post = async (path: string, body: object = {}) => {
    const res = await fetch(`${legacy.baseUrl}${path}`, { method: 'POST', headers: { authorization: `Bearer ${root}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    if (res.status !== 200) throw new Error(`${path}: ${res.status} ${await res.text()}`)
    return res
  }
  const url = new URL(legacy.baseUrl)
  const socket = io(url.origin, { path: `${url.pathname}/socket.io`, transports: ['websocket'] })
  let events: Array<{ event: string; data: unknown }> = []
  let onScanned = () => {}
  socket.onAny((event: string, data: { action?: string }) => {
    if (SCAN_EVENTS.includes(event)) events.push({ event, data })
    if (event === 'task_finished' && data.action === 'library-scan') onScanned()
  })
  await new Promise<void>((resolve) => {
    socket.on('connect', () => socket.emit('auth', root))
    socket.on('init', () => resolve())
  })

  const dir = join(legacy.mediaDir, 'scan-books')
  await buildBooks(dir)
  // The watcher is off: only the two scans below touch the library.
  const library = (await (await post('/api/libraries', { name: 'Scan Books', mediaType: 'book', folders: [{ fullPath: dir }], settings: { disableWatcher: true } })).json()) as { id: string }
  const db = new Database(join(legacy.configDir, 'absdatabase.sqlite'), { readonly: true })
  const reader = new ScanReader(db, library.id, legacy.metadataDir, dir)
  const scan = async () => {
    events = []
    const scanned = new Promise<void>((resolve) => (onScanned = resolve))
    await post(`/api/libraries/${library.id}/scan`)
    await scanned
    return { rows: reader.read(), events: reader.events(events) }
  }

  const added = await scan()
  changeBooks(dir)
  const updated = await scan()
  db.close()
  socket.disconnect()
  writeFileSync(join(import.meta.dir, 'legacy-scan-books.json'), JSON.stringify({ added, updated }, null, 2) + '\n')
} finally {
  await stop()
}
