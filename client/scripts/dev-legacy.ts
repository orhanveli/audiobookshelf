/**
 * Starts only the legacy server on a temp copy of the contract fixture, for `ABS_SERVER_URL=<origin> bun run --cwd client dev`.
 * Needs `scripts/fetch-legacy.sh && cd legacy && npm ci && npm run build:server` and FFMPEG_PATH/FFPROBE_PATH. Stops on Ctrl-C.
 * Run: `bun client/scripts/dev-legacy.ts`
 */
import { FIXTURE_USERS } from '../../contract/fixtures/users.ts'
import { startServers } from '../../contract/src/servers.ts'

const { legacy } = await startServers({ only: 'legacy', area: 'dev' })
const origin = new URL(legacy.baseUrl).origin
console.log(`Legacy server: ${legacy.baseUrl}`)
console.log(`Client dev:    ABS_SERVER_URL=${origin} bun run --cwd client dev`)
console.log('Fixture logins:')
for (const [actor, { username, password }] of Object.entries(FIXTURE_USERS)) console.log(`  ${actor.padEnd(10)} ${username} / ${password}`)
console.log('Ctrl-C stops the server.')
// startServers stops the server and exits on SIGINT/SIGTERM; keep the process alive until then.
setInterval(() => {}, 1 << 30)
