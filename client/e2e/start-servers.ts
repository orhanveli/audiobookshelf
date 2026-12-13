/**
 * Runs under Bun (the contract harness needs `bun:sqlite`), started by global-setup.ts, which runs under Node: starts the
 * parity servers, prints their origins as one JSON line and stops them when stdin closes.
 */
import { startParityServers } from '../scripts/parity/servers.ts'

const servers = await startParityServers()
console.log(`E2E_SERVERS ${JSON.stringify({ legacyOrigin: servers.legacyOrigin, clientOrigin: servers.clientOrigin, basePath: servers.basePath })}`)
process.stdin.resume()
process.stdin.on('end', () => void servers.stop().finally(() => process.exit(0)))
