import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { extname, join, normalize, sep } from 'node:path'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm'
}

/**
 * Serves one built client under `basePath/` (files as they are, a directory its index.html, every other navigation gets its `index.html`) and can
 * switch to another build on the same origin, the way an upgrade from the legacy client to this one looks to a browser.
 */
export async function startSwapServer(rootDir: string, basePath = '/audiobookshelf'): Promise<{ origin: string; swap(dir: string): void; stop(): Promise<void> }> {
  let root = rootDir
  const server = createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname)
    if (!pathname.startsWith(basePath + '/')) return void res.writeHead(404).end()
    const file = normalize(join(root, pathname.slice(basePath.length)))
    const inRoot = file === root || file.startsWith(root + sep)
    // A directory serves its own index.html (express.static does; legacy's worker precaches `${base}/?standalone=true`).
    const found = [file, join(file, 'index.html')].find((f) => inRoot && existsSync(f) && statSync(f).isFile())
    const navigation = req.headers['sec-fetch-mode'] === 'navigate' || (req.headers.accept ?? '').includes('text/html')
    const target = found ?? (navigation ? join(root, 'index.html') : undefined)
    if (!target) return void res.writeHead(404).end()
    res.writeHead(200, { 'content-type': TYPES[extname(target)] ?? 'application/octet-stream', 'cache-control': 'no-cache' })
    createReadStream(target).pipe(res)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    origin: `http://127.0.0.1:${port}`,
    swap: (dir) => void (root = dir),
    stop: () => new Promise((resolve) => server.close(() => resolve()))
  }
}
