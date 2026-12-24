// Captures `test/fixtures/feed.xml`, legacy's `GET /feed/fixture-feed`, which test/collections-feeds/feed-xml.test.ts compares against.
// Never edit the XML by hand; regenerate it (needs `scripts/fetch-legacy.sh && cd legacy && npm ci && npm run build:server` first), with the same
// environment as test/fixtures/capture-legacy-items.ts:
//
//   FFMPEG_PATH=/abs/ffmpeg FFPROBE_PATH=/abs/ffprobe NUSQLITE3_PATH=/abs/libnusqlite3.<so|dylib> \
//   bun server/test/collections-feeds/capture-feed-xml.ts
//
// The request carries `Host: localhost:3333`, so the host prefix in the XML is `http://localhost:3333/audiobookshelf`.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { startServers } from '../../../contract/src/servers'

const { legacy, stop } = await startServers({ only: 'legacy', area: 'capture-feed' })
try {
  const res = await fetch(`${legacy.baseUrl}/feed/fixture-feed`, { headers: { host: 'localhost:3333' } })
  if (res.status !== 200) throw new Error(`/feed/fixture-feed: ${res.status}`)
  writeFileSync(join(import.meta.dir, '../fixtures/feed.xml'), await res.text())
} finally {
  await stop()
}
