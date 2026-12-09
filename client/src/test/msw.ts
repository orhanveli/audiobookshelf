import { setupServer } from 'msw/node'
import { routerBasePath } from '@/config'

/** MSW server for every test; tests add handlers with `server.use(...)`. Unhandled requests fail the test. */
export const server = setupServer()

/** A server path under the build-time base path, as the app requests it (`/audiobookshelf/api/...`). */
export function apiPath(p: string): string {
  return routerBasePath + p
}
