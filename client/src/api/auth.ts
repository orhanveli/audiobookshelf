import { api } from '@/lib/http'
import type { ServerStatus } from './types/misc'
import type { AuthResponse } from './types/user'

/** `POST /api/authorize` with the stored token (legacy `login.vue` `checkAuth`); the response has no `accessToken`. */
export function authorize(token: string): Promise<AuthResponse> {
  return api.post<AuthResponse>('/api/authorize', undefined, { headers: { Authorization: `Bearer ${token}` } })
}

/** `POST /login`. Legacy sends `password || ''`; a 200 may carry `{ error }` instead of the auth payload. */
export function login(username: string, password: string | null | undefined): Promise<AuthResponse | { error: string }> {
  return api.post<AuthResponse | { error: string }>('/login', { username, password: password || '' })
}

/** `POST /logout` (`?allDevices=1` for every device); an OIDC logout answers with `redirect_url`. */
export function logout(allDevices: boolean): Promise<{ redirect_url?: string } | null> {
  return api.post<{ redirect_url?: string } | null>('/logout', undefined, { query: { allDevices: allDevices ? 1 : undefined } })
}

/** `GET /status` (unauthenticated server status for the login page). */
export function getStatus(): Promise<ServerStatus> {
  return api.get<ServerStatus>('/status')
}
