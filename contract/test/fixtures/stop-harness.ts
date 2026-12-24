// Run by servers.test.ts and servers-image.test.ts as a separate process: starts one server (legacy, or the one named in the
// first argument), prints where it lives, then waits to be signalled.
import path from 'node:path'
import { startServers } from '../../src/servers'

const only = process.argv[2] === 'next' ? 'next' : 'legacy'
const s = await startServers({ area: 'signal', only })
const handle = s[only]!
console.log(JSON.stringify({ tmpRoot: path.dirname(path.dirname(handle.configDir)), pid: handle.pid, container: handle.container }))
await new Promise(() => {}) // alive until a signal handler exits the process
