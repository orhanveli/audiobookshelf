// Captures the legacy response `listening.test.ts` compares against: `GET /api/me/listening-stats` as `user` (who holds the
// fixture's playback sessions), with legacy running in TZ=UTC. Never edit the JSON by hand; regenerate it (needs
// `scripts/fetch-legacy.sh && cd legacy && npm ci && npm run build:server` first):
//
//   FFMPEG_PATH=/abs/ffmpeg FFPROBE_PATH=/abs/ffprobe NUSQLITE3_PATH=/abs/libnusqlite3.<so|dylib> \
//   bun server/test/users-auth/capture-legacy-listening.ts
//
// On macOS also set SQLITE_CUSTOM_LIB_PATH to a Homebrew libsqlite3 (the system SQLite cannot load extensions); not needed on Linux.
// `capturedOn` is the UTC day of the capture: legacy's `today` total counts the sessions dated that day, so the test runs on it.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loginActors } from '../../../contract/src/run'
import { startServers } from '../../../contract/src/servers'
import { FIXTURE_BUILD_ROOTS } from '../../../contract/fixtures/roots'

const { legacy, stop } = await startServers({ only: 'legacy', area: 'capture', env: { TZ: 'UTC' } })
try {
  const tokens = await loginActors(legacy, new Set(['user']))
  const capturedOn = new Date().toISOString().slice(0, 10)
  // The server ran on temp copies; write the roots the fixture DB itself holds, so the file matches a raw copy of that DB.
  const roots: Array<[string, string]> = [[legacy.mediaDir, FIXTURE_BUILD_ROOTS.media], [legacy.metadataDir, FIXTURE_BUILD_ROOTS.metadata], [legacy.configDir, FIXTURE_BUILD_ROOTS.config]]
  const toBuildRoots = (text: string) => roots.reduce((t, [from, to]) => t.split(from).join(to), text)
  const res = await fetch(`${legacy.baseUrl}/api/me/listening-stats`, { headers: { authorization: `Bearer ${tokens.user}` } })
  if (res.status !== 200) throw new Error(`listening-stats: ${res.status}`)
  writeFileSync(join(import.meta.dir, 'listening-stats-user.json'), JSON.stringify({ capturedOn, stats: JSON.parse(toBuildRoots(await res.text())) }, null, 2) + '\n')
} finally {
  await stop()
}
