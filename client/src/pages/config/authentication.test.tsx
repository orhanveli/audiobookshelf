import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { routerBasePath } from '@/config'
import { toast } from '@/lib/toast'
import { Route } from '@/routes/_authed/config/authentication'
import { useSession } from '@/stores/session'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { Page } from './authentication'

const authSettings = (extra: object = {}) => ({
  authLoginCustomMessage: null,
  authActiveAuthMethods: ['local'],
  authOpenIDIssuerURL: null,
  authOpenIDAuthorizationURL: null,
  authOpenIDTokenURL: null,
  authOpenIDUserInfoURL: null,
  authOpenIDJwksURL: null,
  authOpenIDLogoutURL: null,
  authOpenIDClientID: null,
  authOpenIDClientSecret: null,
  authOpenIDTokenSigningAlgorithm: 'RS256',
  authOpenIDButtonText: 'Login with OpenId',
  authOpenIDAutoLaunch: false,
  authOpenIDAutoRegister: false,
  authOpenIDMatchExistingBy: null,
  authOpenIDMobileRedirectURIs: ['audiobookshelf://oauth'],
  authOpenIDGroupClaim: '',
  authOpenIDAdvancedPermsClaim: '',
  authOpenIDSamplePermissions: { canDownload: false },
  ...extra
})

function setup(settings = authSettings()) {
  server.use(http.get(apiPath('/api/auth-settings'), () => HttpResponse.json(settings)))
  return renderWithProviders(<Page />, { session: { user: { id: 'me', type: 'root', permissions: {} } as never } })
}

function capturePatch(response: object = { updated: true, serverSettings: { id: 'server-settings' } }) {
  const bodies: Record<string, unknown>[] = []
  server.use(http.patch(apiPath('/api/auth-settings'), async ({ request }) => (bodies.push((await request.json()) as Record<string, unknown>), HttpResponse.json(response))))
  return bodies
}

describe('config/authentication', () => {
  afterEach(() => vi.restoreAllMocks())

  it('route loader: a failed GET /api/auth-settings redirects to /config', async () => {
    server.use(http.get(apiPath('/api/auth-settings'), () => HttpResponse.json({}, { status: 500 })))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const loader = Route.options.loader as unknown as () => Promise<unknown>
    await expect(loader()).rejects.toMatchObject({ options: { to: '/config' } })
  })

  it('save local only: PATCH /api/auth-settings with the settings, null custom message and the active methods; stores server settings', async () => {
    const bodies = capturePatch()
    const success = vi.spyOn(toast, 'success')
    const { user } = setup()
    await user.click(await screen.findByRole('button', { name: 'Save' }))
    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]).toMatchObject({ authActiveAuthMethods: ['local'], authLoginCustomMessage: null, authOpenIDSubfolderForRedirectURLs: routerBasePath })
    await waitFor(() => expect(success).toHaveBeenCalledWith('Server settings updated'))
    expect(useSession.getState().serverSettings).toEqual({ id: 'server-settings' })
  })

  it('no method enabled is rejected; not updated shows an info toast', async () => {
    const bodies = capturePatch({ updated: false, serverSettings: {} })
    const error = vi.spyOn(toast, 'error')
    const info = vi.spyOn(toast, 'info')
    const { user } = setup()
    const local = await screen.findByRole('checkbox', { name: 'Password Authentication' })
    await user.click(local)
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(error).toHaveBeenCalledWith('Must have at least one authentication method enabled')
    await user.click(local)
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(info).toHaveBeenCalledWith('No updates were necessary'))
    expect(bodies).toHaveLength(1)
  })

  it('OpenID: validation messages as legacy, nothing sent', async () => {
    const bodies = capturePatch()
    const error = vi.spyOn(toast, 'error')
    const { user } = setup(authSettings({ authOpenIDMobileRedirectURIs: ['*', 'bad uri'], authOpenIDGroupClaim: '1bad' }))
    await user.click(await screen.findByRole('checkbox', { name: 'OpenID Connect Authentication' }))
    await user.click(screen.getByRole('button', { name: 'Save' }))
    const messages = error.mock.calls.map((c) => c[0])
    expect(messages).toEqual(['Issuer URL required', 'Authorize URL required', 'Token URL required', 'Userinfo URL required', 'JWKS URL required', 'Client ID required', 'Client Secret required', 'Mobile Redirect URIs: Asterisk (*) must be the only entry if used', 'Group Claim: Invalid claim name'])
    expect(bodies).toHaveLength(0)
  })

  it('OpenID issuer discovery fills the endpoints and the signing algorithm list', async () => {
    let issuer: string | null = null
    server.use(
      http.get(apiPath('/auth/openid/config'), ({ request }) => {
        issuer = new URL(request.url).searchParams.get('issuer')
        return HttpResponse.json({ issuer: 'https://idp.test', authorization_endpoint: 'https://idp.test/auth', token_endpoint: 'https://idp.test/token', userinfo_endpoint: 'https://idp.test/userinfo', end_session_endpoint: 'https://idp.test/logout', jwks_uri: 'https://idp.test/jwks', id_token_signing_alg_values_supported: ['ES256', 'RS512'] })
      })
    )
    const { user } = setup(authSettings({ authActiveAuthMethods: ['local', 'openid'], authOpenIDIssuerURL: 'https://idp.test/.well-known/openid-configuration' }))
    await user.click(await screen.findByRole('button', { name: /Auto-populate/ }))
    await waitFor(() => expect(issuer).toBe('https://idp.test'))
    expect(await screen.findByDisplayValue('https://idp.test/auth')).toBeInTheDocument()
    expect(screen.getByDisplayValue('https://idp.test/jwks')).toBeInTheDocument()
    expect(screen.getByDisplayValue('https://idp.test/logout')).toBeInTheDocument()
    // RS256 is not supported by the issuer, so the first supported one is selected.
    expect(screen.getByRole('button', { name: /Signing Algorithm/ })).toHaveTextContent('ES256')
  })

  it('custom login message: unchecked or blank sends null, checked sends the editor HTML', async () => {
    const bodies = capturePatch()
    const { user } = setup(authSettings({ authLoginCustomMessage: '<p>Hello</p>' }))
    await user.click(await screen.findByRole('button', { name: 'Save' }))
    await waitFor(() => expect(bodies[0]?.authLoginCustomMessage).toBe('<p>Hello</p>'))
    await user.click(screen.getByRole('checkbox', { name: 'Custom Message on Login' }))
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(bodies[1]?.authLoginCustomMessage).toBeNull())
  })
})
