// Captures the legacy responses that test/serializers/*.test.ts and test/services/library-items.test.ts compare against.
// Never edit the JSON files by hand; regenerate them (needs `scripts/fetch-legacy.sh && cd legacy && npm ci && npm run build:server` first):
//
//   FFMPEG_PATH=/abs/ffmpeg FFPROBE_PATH=/abs/ffprobe NUSQLITE3_PATH=/abs/libnusqlite3.<so|dylib> \
//   bun server/test/fixtures/capture-legacy-items.ts
//
// On macOS also set SQLITE_CUSTOM_LIB_PATH to a Homebrew libsqlite3 (the system SQLite cannot load extensions); not needed on Linux.
//
// It starts the legacy server on a copy of the contract fixture and writes, per item slug: `item-<slug>.json`
// (`GET /api/items/:id?expanded=1`), `item-<slug>.plain.json` (`GET /api/items/:id`) and `item-<slug>.minified.json`
// (the item's entry in `GET /api/libraries/:id/items?minified=1`); plus the authors, the series and the
// `metadata.json` legacy wrote for `Book Solo`; and `listening-sessions-user.json` (`GET /api/me/listening-sessions` as `user`,
// who holds the fixture's closed playback sessions), and `series-filter-items.json` (`GET /api/libraries/:id/items?filter=series.<id>&minified=1`
// per series, keyed by series id: the per-item `media.metadata.series` legacy adds for that filter); and `playlist-fixture.json` /
// `playlist-podcast.json` (`GET /api/playlists/:id` for `Fixture Playlist` as `user` and `Podcast Playlist` as `admin`).
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loginActors } from '../../../contract/src/run'
import { startServers } from '../../../contract/src/servers'
import { FIXTURE_BUILD_ROOTS } from '../../../contract/fixtures/roots'

const OUT = import.meta.dir
const SLUGS: Record<string, string> = { 'Book Solo': 'book-solo', 'Fixture Podcast': 'podcast', 'Ebook Only': 'ebook-only', 'Book 1': 'book-1' }

const { legacy, stop } = await startServers({ only: 'legacy', area: 'capture' })
try {
  const tokens = await loginActors(legacy, new Set(['root', 'user', 'admin']))
  const get = async (path: string, token = tokens.root) => {
    const res = await fetch(`${legacy.baseUrl}${path}`, { headers: { authorization: `Bearer ${token}` } })
    if (res.status !== 200) throw new Error(`${path}: ${res.status}`)
    return res.text()
  }
  // The server ran on temp copies; write the roots the fixture DB itself holds, so the files match a raw copy of that DB.
  const roots: Array<[string, string]> = [[legacy.mediaDir, FIXTURE_BUILD_ROOTS.media], [legacy.metadataDir, FIXTURE_BUILD_ROOTS.metadata], [legacy.configDir, FIXTURE_BUILD_ROOTS.config]]
  const toBuildRoots = (text: string) => roots.reduce((t, [from, to]) => t.split(from).join(to), text)
  const write = (name: string, text: string) => writeFileSync(join(OUT, name), JSON.stringify(JSON.parse(toBuildRoots(text)), null, 2) + '\n')

  const libraries = JSON.parse(await get('/api/libraries')).libraries as Array<{ id: string }>
  const listed: Record<string, { id: string; media: { metadata: { title: string } } }> = {}
  for (const lib of libraries) {
    const { results } = JSON.parse(await get(`/api/libraries/${lib.id}/items?minified=1&limit=0`))
    for (const item of results) listed[item.media.metadata.title] = item
  }
  for (const [title, slug] of Object.entries(SLUGS)) {
    const item = listed[title]
    if (!item) throw new Error(`fixture item "${title}" not found`)
    write(`item-${slug}.json`, await get(`/api/items/${item.id}?expanded=1`))
    write(`item-${slug}.plain.json`, await get(`/api/items/${item.id}`))
    write(`item-${slug}.minified.json`, JSON.stringify(item))
    if (slug === 'book-solo') writeFileSync(join(OUT, 'metadata-book-solo.json'), toBuildRoots(readFileSync(join(legacy.metadataDir, 'items', item.id, 'metadata.json'), 'utf8')))
  }
  const authors: unknown[] = []
  const series: unknown[] = []
  const seriesFilterItems: Record<string, unknown> = {}
  for (const lib of libraries) {
    for (const a of JSON.parse(await get(`/api/libraries/${lib.id}/authors`)).authors ?? []) authors.push(JSON.parse(await get(`/api/authors/${a.id}`)))
    // filterdata lists every series; `/series` would hide single-book ones (library setting hideSingleBookSeries).
    for (const s of JSON.parse(await get(`/api/libraries/${lib.id}/filterdata`)).series ?? []) {
      series.push(JSON.parse(await get(`/api/series/${s.id}`)))
      // Legacy decodes the filter value with `Buffer.from(decodeURIComponent(v), 'base64')`.
      seriesFilterItems[s.id] = JSON.parse(await get(`/api/libraries/${lib.id}/items?minified=1&filter=series.${encodeURIComponent(btoa(s.id))}`))
    }
  }
  write('authors.json', JSON.stringify(authors))
  write('series.json', JSON.stringify(series))
  write('series-filter-items.json', JSON.stringify(seriesFilterItems))
  write('listening-sessions-user.json', await get('/api/me/listening-sessions', tokens.user))
  // Playlists are per user: each is read as its owner.
  for (const [name, file, token] of [['Fixture Playlist', 'playlist-fixture.json', tokens.user], ['Podcast Playlist', 'playlist-podcast.json', tokens.admin]] as const) {
    const playlist = (JSON.parse(await get('/api/playlists', token)).playlists as Array<{ id: string; name: string }>).find((p) => p.name === name)
    if (!playlist) throw new Error(`fixture playlist "${name}" not found`)
    write(file, await get(`/api/playlists/${playlist.id}`, token))
  }
} finally {
  await stop()
}
