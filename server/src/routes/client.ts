import { existsSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { Hono } from 'hono'
import type { AppEnv } from '../app'
import type { AppConfig } from '../config'
import type { AppDeps } from '../deps'
import { sendFile } from '../http/send-file'
import { logger } from '../lib/logger'

/** First path segments that belong to the server: an unknown path under them stays an error, so an API client never reads HTML as success. */
const SERVER_SEGMENTS = new Set(['api', 'hls', 'public', 'feed', 'auth', 'socket.io', 'init', 'status', 'ping', 'healthcheck', 'logout'])

const indexOf = (config: AppConfig): string => join(config.clientDistPath, 'index.html')

/** Called once at start (`index.ts`). */
export function warnWithoutClient(config: AppConfig): void {
  if (!existsSync(indexOf(config))) logger.warn(`[Server] No client build in "${config.clientDistPath}": the web client is not served`)
}

/** The normalised path below `root` that a request path names ('' is `root` itself), or null when it does not decode or has a `..` segment (only an encoded one gets here). */
function pathInside(root: string, requestPath: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(requestPath) // Hono decoded all but the reserved characters (`%2F`, `%25`, ...)
  } catch {
    return null
  }
  if (decoded.includes('\0') || decoded.split('/').includes('..')) return null
  return relative(root, resolve(root, `./${decoded}`))
}

/** Not `Bun.file(path).exists()`: that throws for a path that is too long. */
const isFile = (path: string): Promise<boolean> =>
  stat(path).then(
    (st) => st.isFile(),
    () => false
  )

/**
 * The client build (`config.clientDistPath`) at `<base>`: its files, and `index.html` for every page of the app. Mount it last.
 * A middleware, not a GET route, so it adds nothing to the `Allow` header of `implicitOptions`; what it does not answer goes
 * on to `notFound`.
 */
export function clientRoutes({ config }: AppDeps): Hono<AppEnv> {
  const { clientDistPath, routerBasePath } = config
  const router = new Hono<AppEnv>()
  const indexPath = indexOf(config)
  if (!existsSync(indexPath)) return router

  return router.use('*', async (c, next) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') return next()
    const path = pathInside(clientDistPath, c.req.path.slice(routerBasePath.length))
    if (path === null) return next()
    if (path === '') return sendFile(c, indexPath)

    const segments = path.split(sep)
    const first = segments[0]!.toLowerCase() // legacy's routes ignore case, so `/API/x` is no page of the app either
    if (SERVER_SEGMENTS.has(first)) return next()

    const filePath = join(clientDistPath, path)
    if (!segments.some((segment) => segment.startsWith('.')) && (await isFile(filePath))) return sendFile(c, filePath)

    // A missing script must be an error: after an update, an open page would run `index.html` as code.
    if (first === 'assets') return next()
    if (c.req.header('accept')?.includes('text/html') || !segments.at(-1)!.includes('.')) return sendFile(c, indexPath)
    return next()
  })
}
