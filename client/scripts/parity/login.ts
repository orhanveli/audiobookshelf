import type { Page } from '@playwright/test'
import { FIXTURE_USERS } from '../../../contract/fixtures/users.ts'
import type { Actor } from './types.ts'

/** Access tokens per actor, fetched once per run (both apps talk to the same legacy server). */
const tokens = new Map<Actor, string>()

async function accessToken(origin: string, basePath: string, actor: Exclude<Actor, 'anon'>): Promise<string> {
  const cached = tokens.get(actor)
  if (cached) return cached
  const res = await fetch(`${origin}${basePath}/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-return-tokens': 'true' },
    body: JSON.stringify(FIXTURE_USERS[actor])
  })
  if (!res.ok) throw new Error(`POST /login as ${actor}: ${res.status} ${await res.text()}`)
  const { user } = (await res.json()) as { user: { accessToken?: string; token?: string } }
  const token = user.accessToken ?? user.token
  if (!token) throw new Error(`POST /login as ${actor} returned no access token`)
  tokens.set(actor, token)
  return token
}

/**
 * Opens `path` as `actor`: both apps keep the token in localStorage `token` and their login page, given a valid one,
 * authorizes and replaces itself with `?redirect=`. `anon` opens the path directly.
 */
export async function openAs(page: Page, appOrigin: string, apiOrigin: string, basePath: string, actor: Actor, path: string): Promise<void> {
  if (actor === 'anon') {
    await page.goto(`${appOrigin}${basePath}${path}`)
    return
  }
  const token = await accessToken(apiOrigin, basePath, actor)
  await page.addInitScript((t) => localStorage.setItem('token', t), token)
  await page.goto(`${appOrigin}${basePath}/login?redirect=${encodeURIComponent(path)}`)
  const target = path.split('?')[0]
  await page.waitForURL((url) => url.pathname.replace(/\/$/, '') === `${basePath}${target}`.replace(/\/$/, '') || !url.pathname.endsWith('/login'), { timeout: 15_000 })
}
