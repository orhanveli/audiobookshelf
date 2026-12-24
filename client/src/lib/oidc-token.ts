import { routerBasePath } from '@/config'

/**
 * Legacy `login.vue`: after an OpenID login the server redirects to `/login?accessToken=…`. Called from `main.tsx` before
 * any app code runs or requests anything, so the token is stored and gone from the address bar and the history entry first
 * (P4-R47). The requests `index.html` makes itself still go out before it.
 */
export function takeOidcToken(): void {
  const url = new URL(window.location.href)
  const token = url.searchParams.get('accessToken')
  if (!token || url.pathname.replace(/\/$/, '') !== `${routerBasePath}/login`) return
  localStorage.setItem('token', token)
  url.searchParams.delete('accessToken')
  window.history.replaceState(window.history.state, '', url.href)
}
