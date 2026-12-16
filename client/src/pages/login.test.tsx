import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw/http'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { AuthResponse, User } from '@/api/types/user'
import { routerBasePath } from '@/config'
import { browser } from '@/lib/browser'
import { useSession } from '@/stores/session'
import { makeLibrary, makeUser, renderApp, serverSettings, useAppHandlers } from '@/test/app'
import { fakeSocketModule } from '@/test/fake-socket'
import { server } from '@/test/msw'
import { takeOidcToken } from '@/lib/oidc-token'

vi.mock('socket.io-client', () => fakeSocketModule())

const authResponse = (user: User, userDefaultLibraryId: string | null = 'lib1'): AuthResponse => ({ user, userDefaultLibraryId, serverSettings, ereaderDevices: [], Source: 'docker' })
const status = (body: Record<string, unknown> = {}) => http.get(routerBasePath + '/status', () => HttpResponse.json({ isInit: true, language: 'en-us', authMethods: ['local'], authFormData: {}, ...body }))

/** Opens `/login<search>` with the address bar at the same URL (legacy read `location.href`). */
function openLogin(search = '') {
  window.history.replaceState(null, '', `${routerBasePath}/login${search}`)
  return renderApp(`/login${search}`)
}

beforeEach(() => {
  useAppHandlers([makeLibrary('lib1')])
})

describe('stored token', () => {
  test('?accessToken= is stored and removed from the address bar at start-up, before /api/authorize is sent', async () => {
    const events: string[] = []
    const replaceState = vi.spyOn(window.history, 'replaceState')
    replaceState.mockImplementation(function (this: History, ...args) {
      events.push(`replaceState ${String(args[2])}`)
    })
    server.use(
      http.post(routerBasePath + '/api/authorize', ({ request }) => {
        events.push(`authorize ${request.headers.get('Authorization')}`)
        return HttpResponse.json(authResponse(makeUser('root')))
      })
    )
    window.history.pushState(null, '', `${routerBasePath}/login?accessToken=t9&autoLaunch=0`)
    takeOidcToken() // main.tsx, before the app renders
    const { router } = renderApp('/login?autoLaunch=0')

    await waitFor(() => expect(router.state.location.pathname).toBe('/library/lib1'))
    expect(events[0]).toBe(`replaceState http://localhost:3000${routerBasePath}/login?autoLaunch=0`)
    expect(events).toContain('authorize Bearer t9')
    expect(events.indexOf('authorize Bearer t9')).toBeGreaterThan(0)
    expect(localStorage.getItem('token')).toBe('t9')
  })

  test.each([
    ['honours redirect', 'root', '?redirect=%2Fitem%2F1', '/item/1'],
    ['keeps a non-admin off config pages', 'user', '?redirect=%2Fconfig%2Fusers', '/library/lib1'],
    ['lets a non-admin open their stats', 'user', '?redirect=%2Fconfig%2Fstats', '/config/stats'],
    // Legacy's router treated `redirect` as an app path; an absolute or protocol-relative URL must not leave the app.
    ['ignores an absolute URL redirect', 'root', '?redirect=https%3A%2F%2Fevil.example%2Fx', '/library/lib1'],
    ['ignores a protocol-relative redirect', 'root', '?redirect=%2F%2Fevil.example%2Fx', '/library/lib1'],
    ['ignores a backslash redirect', 'root', '?redirect=%2F%5Cevil.example%2Fx', '/library/lib1'],
    ['ignores a double-backslash redirect', 'root', '?redirect=%2F%5C%5Cevil.example%2Fx', '/library/lib1'],
    ['ignores a javascript: redirect', 'root', '?redirect=javascript%3Aalert(1)', '/library/lib1'],
    ['ignores a redirect with a leading space', 'root', '?redirect=%20https%3A%2F%2Fevil.example%2Fx', '/library/lib1'],
    ['ignores a redirect with a leading tab', 'root', '?redirect=%09%2F%2Fevil.example%2Fx', '/library/lib1'],
    ['ignores a redirect with a leading newline', 'root', '?redirect=%0A%2F%2Fevil.example%2Fx', '/library/lib1'],
    // The URL parser drops tabs and newlines, so these would read as `//evil.example`.
    ['ignores a slash-tab-slash redirect', 'root', '?redirect=%2F%09%2Fevil.example%2Fx', '/library/lib1'],
    ['ignores a slash-newline-slash redirect', 'root', '?redirect=%2F%0A%2Fevil.example%2Fx', '/library/lib1']
  ])('%s', async (_name, type, search, expected) => {
    localStorage.setItem('token', 'tok')
    server.use(http.post(routerBasePath + '/api/authorize', () => HttpResponse.json(authResponse(makeUser(type as 'root' | 'user')))))
    // The item page (Task 5) loads its item in the route.
    server.use(http.get(routerBasePath + '/api/items/1', () => HttpResponse.json({ id: '1', libraryId: 'lib1', mediaType: 'book', isMissing: false, isInvalid: false, media: { id: 'b1', tags: [], metadata: { title: 'Book', authors: [], series: [] } } })))
    const { router } = openLogin(search)
    await waitFor(() => expect(router.state.location.href).toBe(expected))
  })

  test('root with no library goes to /config/libraries; a user to the oops page', async () => {
    localStorage.setItem('token', 'tok')
    server.use(http.post(routerBasePath + '/api/authorize', () => HttpResponse.json(authResponse(makeUser('root'), null))))
    const root = openLogin()
    await waitFor(() => expect(root.router.state.location.pathname).toBe('/config/libraries'))
    root.unmount()

    useSession.setState({ user: null })
    server.use(http.post(routerBasePath + '/api/authorize', () => HttpResponse.json(authResponse(makeUser('user'), null))))
    const user = openLogin()
    await waitFor(() => expect(user.router.state.location.href).toBe('/oops?message=No%20libraries%20available'))
  })

  test('an old token shows the re-login warning and fills the username', async () => {
    localStorage.setItem('token', 'tok')
    server.use(
      status(),
      http.post(routerBasePath + '/api/authorize', () => HttpResponse.json(authResponse(makeUser('admin', { username: 'adam', isOldToken: true }))))
    )
    openLogin()
    expect(await screen.findByText('Authentication has been improved for security. All users are required to re-login.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'More Info' })).toHaveAttribute('href', 'https://github.com/advplyr/audiobookshelf/discussions/4460')
    expect(screen.getByDisplayValue('adam')).toBeInTheDocument()
  })
})

describe('server status', () => {
  test('a new server shows the root setup form, which posts /init', async () => {
    const init = vi.fn()
    const reload = vi.spyOn(browser, 'reload').mockImplementation(() => {})
    server.use(
      status({ isInit: false, ConfigPath: '/config', MetadataPath: '/metadata' }),
      http.post(routerBasePath + '/init', async ({ request }) => {
        init(await request.json())
        return HttpResponse.json({})
      })
    )
    const { container } = openLogin()
    expect(await screen.findByText('Initial Server Setup')).toBeInTheDocument()
    expect(screen.getByDisplayValue('/config')).toBeDisabled()
    const [password, confirmPassword] = container.querySelectorAll('input[type=password]')
    await userEvent.type(password, 'secret')
    await userEvent.type(confirmPassword, 'secret')
    await userEvent.click(screen.getByRole('button', { name: 'Submit' }))
    await waitFor(() => expect(init).toHaveBeenCalledWith({ newRoot: { username: 'root', password: 'secret' } }))
    expect(reload).toHaveBeenCalled()
  })

  test('a failed local login shows the server message', async () => {
    server.use(
      status(),
      http.post(routerBasePath + '/login', () => new HttpResponse('Invalid username or password', { status: 401 }))
    )
    vi.spyOn(console, 'error').mockImplementation(() => {})
    openLogin()
    await userEvent.type(await screen.findByLabelText('Username'), 'root')
    await userEvent.click(screen.getByRole('button', { name: 'Submit' }))
    expect(await screen.findByText('Invalid username or password')).toBeInTheDocument()
  })

  test('a local login signs in and opens the default library', async () => {
    server.use(
      status(),
      http.post(routerBasePath + '/login', () => HttpResponse.json(authResponse(makeUser('root', { accessToken: 'new-token' }))))
    )
    const { router } = openLogin()
    await userEvent.type(await screen.findByLabelText('Username'), 'root')
    await userEvent.click(screen.getByRole('button', { name: 'Submit' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/library/lib1'))
    expect(localStorage.getItem('token')).toBe('new-token')
  })

  test('?error= shows inline (no toast) and is removed from the address bar', async () => {
    server.use(status())
    const replaceState = vi.spyOn(window.history, 'replaceState')
    openLogin('?error=boom')
    const error = await screen.findByText('boom')
    expect(error).toHaveClass('text-error')
    expect(replaceState).toHaveBeenLastCalledWith(expect.anything(), '', `http://localhost:3000${routerBasePath}/login`)
    expect(document.querySelector('[data-sonner-toast]')).toBeNull()
  })

  test('OpenID only hides the local form and shows the OpenID button', async () => {
    server.use(status({ authMethods: ['openid'], authFormData: { authOpenIDButtonText: 'Sign in with SSO' } }))
    openLogin('?autoLaunch=0')
    expect(await screen.findByRole('link', { name: 'Sign in with SSO' })).toHaveAttribute('href', `${routerBasePath}/auth/openid?callback=http://localhost:3000${routerBasePath}/login`)
    expect(screen.queryByLabelText('Username')).not.toBeVisible()
  })

  test('OpenID auto launch redirects unless ?autoLaunch=0', async () => {
    const assign = vi.spyOn(browser, 'assign').mockImplementation(() => {})
    server.use(status({ authMethods: ['local', 'openid'], authFormData: { authOpenIDAutoLaunch: true } }))
    const first = openLogin()
    await waitFor(() => expect(assign).toHaveBeenCalledWith(`${routerBasePath}/auth/openid?callback=http://localhost:3000${routerBasePath}/login`))
    first.unmount()

    assign.mockClear()
    openLogin('?autoLaunch=0')
    expect(await screen.findByLabelText('Username')).toBeVisible()
    expect(assign).not.toHaveBeenCalled()
  })
})
