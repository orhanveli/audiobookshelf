import type { Plan3Ports } from '../../src/ports'
import { BASE, makeApp, post } from '../auth/helpers'
import { fixtureItemIds } from '../helpers/fixture-items'

export const PASSWORDS = { root: 'contract-root-pw', admin: 'contract-admin-pw', user: 'contract-user-pw', guest: 'contract-guest-pw', tagged: 'contract-tagged-pw' } as const
export type Who = keyof typeof PASSWORDS

/** The app on a copy of the fixture DB, with requests that sign in as a fixture user first (tokens cached per user). Call inside a test (`useTempDir`). */
export async function signedInApp(ports?: Plan3Ports) {
  const { app, deps } = await makeApp({ ports })
  const tokens = new Map<Who, string>()
  const token = async (who: Who) => {
    if (!tokens.has(who)) tokens.set(who, (await (await post(app, '/login', { username: who, password: PASSWORDS[who] })).json()).user.accessToken)
    return tokens.get(who)!
  }
  /** `path` below `/api`. */
  const request = async (who: Who, path: string, init: RequestInit = {}) =>
    app.request(`${BASE}/api${path}`, { ...init, headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${await token(who)}` } })
  const get = (who: Who, path: string, headers: Record<string, string> = {}) => request(who, path, { headers })
  return { app, deps, request, get, ids: fixtureItemIds() }
}
