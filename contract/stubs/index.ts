import path from 'node:path'

export type StubHandler = (req: Request) => Response | Promise<Response>
export interface StubServer {
  /** `http://127.0.0.1:<port>`, what `{{stubOrigin}}` becomes. */
  origin: string
  stop(): Promise<void>
}

/**
 * Every `<dir>/<area>.ts` (index.ts excluded, sorted by name) exports `routes: Record<'METHOD /<area>/path', handler>`.
 * A key must start with its own module's `/<area>/`, so areas can't collide; a repeated key is an error.
 * shortcut: keys match the path exactly (no params, no wildcards); add matching when a case needs it.
 */
export async function loadStubRoutes(dir: string): Promise<Map<string, StubHandler>> {
  const routes = new Map<string, StubHandler>()
  const files = [...new Bun.Glob('*.ts').scanSync({ cwd: dir })].filter((f) => f !== 'index.ts').sort()
  for (const file of files) {
    const area = file.slice(0, -'.ts'.length)
    const mod = (await import(path.join(dir, file))) as { routes?: Record<string, StubHandler> }
    if (!mod.routes || typeof mod.routes !== 'object') throw new Error(`${file} must export \`routes\``)
    for (const [key, handler] of Object.entries(mod.routes)) {
      const m = /^([A-Za-z]+) (\/\S*)$/.exec(key)
      if (!m) throw new Error(`${file}: key "${key}" must look like "GET /${area}/path"`)
      if (!m[2]!.startsWith(`/${area}/`)) throw new Error(`${file}: key "${key}" must start with /${area}/`)
      const normalized = `${m[1]!.toUpperCase()} ${m[2]}`
      if (routes.has(normalized)) throw new Error(`${file}: duplicate key "${key}"`)
      routes.set(normalized, handler)
    }
  }
  return routes
}

/** Serves the remote side of a case (podcast feeds, cover URLs, a custom provider, the OIDC provider) on a free local port. */
export async function startStubServer(dir: string = import.meta.dir): Promise<StubServer> {
  const routes = await loadStubRoutes(dir)
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (req) => routes.get(`${req.method} ${new URL(req.url).pathname}`)?.(req) ?? new Response('stub: no such route', { status: 404 })
  })
  return { origin: `http://127.0.0.1:${server.port}`, stop: async () => void (await server.stop(true)) }
}
