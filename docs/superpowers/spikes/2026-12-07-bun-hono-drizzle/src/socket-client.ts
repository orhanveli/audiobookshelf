import { io } from 'socket.io-client'
const [url, path, transport, token] = process.argv.slice(2) as [string, string, 'websocket' | 'polling', string]
const s = io(url, { path, transports: [transport], reconnection: false, timeout: 4000 })
const done = (r: string) => { console.log(`${url}${path} [${transport}] ${r}`); s.close(); process.exit(0) }
s.on('connect', () => s.emit('auth', token))
s.on('init', (p) => done(`init ${JSON.stringify(p)} transport=${s.io.engine.transport.name}`))
s.on('auth_failed', (p) => done(`auth_failed ${JSON.stringify(p)}`))
s.on('connect_error', (e) => done(`connect_error ${e.message}`))
setTimeout(() => done('TIMEOUT'), 5000)
