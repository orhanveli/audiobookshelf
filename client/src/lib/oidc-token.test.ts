import { afterEach, expect, test, vi } from 'vitest'
import { routerBasePath } from '@/config'
import { takeOidcToken } from './oidc-token'

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

test('?accessToken= on /login is stored and removed from the address bar and the history entry', () => {
  window.history.pushState({ key: 'k1' }, '', `${routerBasePath}/login?accessToken=t9&autoLaunch=0#x`)
  const replaceState = vi.spyOn(window.history, 'replaceState')
  takeOidcToken()
  expect(localStorage.getItem('token')).toBe('t9')
  expect(replaceState).toHaveBeenCalledTimes(1)
  expect(window.location.pathname + window.location.search + window.location.hash).toBe(`${routerBasePath}/login?autoLaunch=0#x`)
  expect(window.history.state).toEqual({ key: 'k1' })
})

test('other pages and a login without the parameter are left alone', () => {
  const replaceState = vi.spyOn(window.history, 'replaceState')
  window.history.pushState(null, '', `${routerBasePath}/item/1?accessToken=t9`)
  takeOidcToken()
  window.history.pushState(null, '', `${routerBasePath}/login?redirect=%2Fitem%2F1`)
  takeOidcToken()
  expect(replaceState).not.toHaveBeenCalled()
  expect(localStorage.getItem('token')).toBeNull()
})
