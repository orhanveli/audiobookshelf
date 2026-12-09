import { Hono } from 'hono'
import { Server as Engine } from '@socket.io/bun-engine'
import { Server as IOServer, type Socket } from 'socket.io'
import { jwtVerify, type JWTPayload } from 'jose'
import { asc, eq, or, sql } from 'drizzle-orm'
import { db } from './db'
import { libraries, settings, users } from '../drizzle/schema'

const BASE = '/audiobookshelf'

// ---- token secret: same source as server/auth/TokenManager.js
const serverSettingsRow = db.select().from(settings).where(eq(settings.key, 'server-settings')).get()
const tokenSecret: string = process.env.JWT_SECRET_KEY ?? JSON.parse(String(serverSettingsRow?.value)).tokenSecret
const secretKey = new TextEncoder().encode(tokenSecret)

type AbsPayload = JWTPayload & { userId?: string; username?: string; type?: string; keyId?: string }
type User = typeof users.$inferSelect & { permissionsObj: Record<string, unknown> }

/** jsonwebtoken.verify(token, secret, { ignoreExpiration: true }) equivalent. */
async function validateAccessToken(token: string): Promise<AbsPayload | null> {
  try {
    // currentDate=epoch disables jose's exp check; caller checks exp like TokenManager does.
    // jsonwebtoken w/ string secret accepts HS256/384/512, so allow the same set.
    const { payload } = await jwtVerify<AbsPayload>(token, secretKey, { algorithms: ['HS256', 'HS384', 'HS512'], currentDate: new Date(0) })
    return payload
  } catch {
    return null
  }
}

/** TokenManager.jwtAuthCheck, JWT branch only (API-key branch skipped in spike). */
async function userFromToken(token: string | undefined): Promise<{ user?: User; error?: string }> {
  if (!token) return { error: 'Invalid token' }
  const p = await validateAccessToken(token)
  if (!p) return { error: 'Invalid token' }
  if (p.type === 'api') return { error: 'API keys not implemented in spike' }
  if (!p.userId || p.type === 'refresh') return { error: 'Invalid token' }
  if (p.exp && p.exp < Date.now() / 1000) return { error: 'Token expired' }
  const row = db
    .select()
    .from(users)
    .where(or(eq(users.id, p.userId), sql`json_extract(${users.extraData}, '$.oldUserId') = ${p.userId}`))
    .get()
  if (!row) return { error: 'Invalid token' }
  if (!row.isActive) return { error: 'Invalid user' }
  return { user: { ...row, permissionsObj: row.permissions ? JSON.parse(String(row.permissions)) : {} } }
}

const ms = (v: unknown) => (v == null ? null : new Date(String(v)).valueOf())

const app = new Hono<{ Variables: { user: User } }>()
const api = new Hono<{ Variables: { user: User } }>()

// passport-jwt: Bearer header OR ?token=
api.use('*', async (c, next) => {
  const auth = c.req.header('authorization')
  const token = auth?.match(/^bearer\s+(.+)$/i)?.[1] ?? c.req.query('token')
  const { user } = await userFromToken(token)
  if (!user) return c.text('Unauthorized', 401)
  c.set('user', user)
  await next()
})

// LibraryController.findAll (no include=stats)
api.get('/libraries', (c) => {
  const user = c.get('user')
  let libs = db.query.libraries.findMany({ with: { libraryFolders: true }, orderBy: [asc(libraries.displayOrder)] }).sync()
  if (!user.permissionsObj.accessAllLibraries) {
    const accessible = (user.permissionsObj.librariesAccessible as string[] | undefined) ?? []
    libs = libs.filter((l) => accessible.includes(String(l.id)))
  }
  return c.json({
    libraries: libs.map((l) => ({
      id: l.id,
      name: l.name,
      folders: l.libraryFolders.map((f) => ({ id: f.id, fullPath: f.path, libraryId: f.libraryId, addedAt: ms(f.createdAt) })),
      displayOrder: l.displayOrder,
      icon: l.icon,
      mediaType: l.mediaType,
      provider: l.provider,
      settings: { ...JSON.parse(String(l.settings ?? '{}')) },
      lastScan: ms(l.lastScan),
      lastScanVersion: l.lastScanVersion,
      createdAt: ms(l.createdAt),
      lastUpdate: ms(l.updatedAt)
    }))
  })
})

// Check 5: Range streaming via Bun.file. Bun.file().slice() + 206 by hand.
app.get(`${BASE}/spike/audio`, (c) => {
  const file = Bun.file(process.env.SPIKE_AUDIO!)
  const size = file.size
  const range = c.req.header('range')
  const m = range?.match(/^bytes=(\d*)-(\d*)$/)
  if (!m) return new Response(file, { headers: { 'Accept-Ranges': 'bytes', 'Content-Type': file.type } })
  let start = m[1] ? Number(m[1]) : size - Number(m[2])
  let end = m[1] && m[2] ? Number(m[2]) : size - 1
  if (!m[1]) start = Math.max(0, start)
  end = Math.min(end, size - 1)
  if (start > end || start >= size) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } })
  return new Response(file.slice(start, end + 1), {
    status: 206,
    headers: { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Type': file.type }
  })
})

app.route(`${BASE}/api`, api)

// ---- Socket.IO: old server runs two io servers, '/socket.io' (legacy) and '<base>/socket.io'
const engines: Engine[] = []
for (const path of ['/socket.io/', `${BASE}/socket.io/`]) {
  const io = new IOServer()
  const engine = new Engine({ path, cors: { origin: '*', methods: ['GET', 'POST'] } })
  io.bind(engine)
  io.on('connection', (socket: Socket) => {
    if (process.env.SPIKE_LOG_HS) console.log("handshake headers", Object.keys(socket.handshake.headers).length, socket.handshake.url)
    socket.on("auth", async (token: string) => {
      const { user, error } = await userFromToken(token)
      if (!user) return socket.emit('auth_failed', { message: error })
      // SocketAuthority also updates lastSeen and emits user_online to admins; skipped in spike.
      const initialPayload: Record<string, unknown> = { userId: user.id, username: user.username }
      if (user.type === 'admin' || user.type === 'root') initialPayload.usersOnline = [] // getUsersOnline() stub
      socket.emit('init', initialPayload)
    })
  })
  engines.push(engine)
  app.all(path, (c) => engine.handleRequest(c.req.raw, c.env as Bun.Server<unknown>))
}

const port = Number(process.env.PORT ?? 3334)
const { websocket, idleTimeout } = engines[0]!.handler()
// Both engines share one Bun websocket handler; bun-engine stores its per-socket state on ws.data.
export default { port, idleTimeout, fetch: app.fetch, websocket }
console.log(`spike listening on :${port}`)
