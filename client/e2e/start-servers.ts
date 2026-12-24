/**
 * Runs under Bun, started by global-setup.ts: starts the parity servers and the contract suite's stub server (the OpenID
 * provider), prints their origins and stops them when stdin closes.
 */
import { startStubServer } from '../../contract/stubs/index.ts'
import { parityServer, startParityServers } from '../scripts/parity/servers.ts'

const servers = await startParityServers({ server: parityServer() })
const stub = await startStubServer()
console.log(`E2E ${JSON.stringify({ apiOrigin: servers.apiOrigin, clientOrigin: servers.clientOrigin, basePath: servers.basePath, stubOrigin: stub.origin })}`)
process.stdin.resume()
process.stdin.on('end', () => void Promise.all([servers.stop(), stub.stop()]).finally(() => process.exit(0)))
