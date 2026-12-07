// Run by servers.test.ts as a separate process: starts legacy, prints where it lives, then waits to be signalled.
import path from 'node:path'
import { startServers } from '../../src/servers'

const s = await startServers({ area: 'signal', only: 'legacy' })
console.log(JSON.stringify({ tmpRoot: path.dirname(path.dirname(s.legacy.configDir)), pid: s.legacy.pid }))
await new Promise(() => {}) // alive until a signal handler exits the process
