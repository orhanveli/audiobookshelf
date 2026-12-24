import type { Context } from 'hono'
import type { AppEnv } from '../app'

/**
 * Per server, the requests whose handler has not answered yet and does not wait for its client. `stopServer` lets these end; a
 * response body that is being sent and a request body that is still arriving depend on the client, so they are not in here.
 */
const working = new WeakMap<Bun.Server<undefined>, Set<Request>>()

export function workingRequests(server: Bun.Server<undefined>): Set<Request> {
  let requests = working.get(server)
  if (!requests) working.set(server, (requests = new Set()))
  return requests
}

/** Runs a request's handler, which counts as working until it answers. */
export async function trackWork(server: Bun.Server<undefined>, request: Request, handle: () => Response | Promise<Response>): Promise<Response> {
  const requests = workingRequests(server)
  requests.add(request)
  try {
    return await handle()
  } finally {
    requests.delete(request)
  }
}

/** Runs `read`, which reads the request's body: until it ends the handler waits for the client. */
export async function readFromClient<T>(c: Context, read: () => Promise<T>): Promise<T> {
  const { server } = (c.env ?? {}) as Partial<AppEnv['Bindings']>
  const requests = server && workingRequests(server)
  const counted = requests?.delete(c.req.raw)
  try {
    return await read()
  } finally {
    if (counted) requests!.add(c.req.raw)
  }
}
