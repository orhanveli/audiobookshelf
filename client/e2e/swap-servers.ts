/**
 * Runs under Bun, started by sw-replace.spec.ts: the legacy server with the legacy client, then, on the line `swap`, the Bun
 * server with this client on the same port, as an upgrade looks to a browser. Stops when stdin closes.
 */
import { startServers } from '../../contract/src/servers.ts'
import { CLIENT_DIST, NO_NETWORK } from '../scripts/parity/servers.ts'

const { legacy, stop: stopLegacy } = await startServers({ only: 'legacy', area: 'swap' })
let stop = stopLegacy
const { origin, port } = new URL(legacy.baseUrl)
console.log(`E2E ${JSON.stringify({ origin })}`)
for await (const line of console) {
  if (line !== 'swap') continue
  await stop()
  ;({ stop } = await startServers({ only: 'next', area: 'swap', port: Number(port), clientDist: CLIENT_DIST, preload: NO_NETWORK }))
  console.log(`E2E ${JSON.stringify({ origin })}`)
}
await stop()
process.exit(0)
