import type { ContractCase } from '../src/types'

// Legacy `Auth.js:363-524` / `OidcAuthStrategy`, against the stub provider `{{stubOrigin}}/users-auth` (contract/stubs/users-auth.ts).
// Every case shares one server pair whose settings the `setup` PATCH turns OIDC on for (a repeat of it changes nothing).

const issuer = '{{stubOrigin}}/users-auth'
const enableOidc: Partial<ContractCase> = {
  mutates: true,
  pairGroup: 'oidc: enabled',
  setup: [
    {
      method: 'PATCH',
      path: '/api/auth-settings',
      as: 'admin',
      body: {
        authActiveAuthMethods: ['local', 'openid'],
        authOpenIDIssuerURL: issuer,
        authOpenIDAuthorizationURL: `${issuer}/authorize`,
        authOpenIDTokenURL: `${issuer}/token`,
        authOpenIDUserInfoURL: `${issuer}/userinfo`,
        authOpenIDJwksURL: `${issuer}/jwks`,
        authOpenIDLogoutURL: `${issuer}/logout`,
        authOpenIDClientID: 'contract-client',
        authOpenIDClientSecret: 'contract-secret',
        authOpenIDSubfolderForRedirectURLs: '/audiobookshelf',
        authOpenIDMobileRedirectURIs: ['audiobookshelf://oauth']
      }
    }
  ]
}
const oidcCase = (c: Omit<ContractCase, 'method' | 'as'> & Partial<Pick<ContractCase, 'method' | 'as'>>): ContractCase => ({ method: 'GET', as: 'anon', ...enableOidc, ...c })
// The state and the PKCE challenge are random per request on each server.
const randomInUrl = 'state=[^&\\s"<]+|code_challenge=[^&\\s"<]+'
const callback = encodeURIComponent('/audiobookshelf/login')

export const cases: ContractCase[] = [
  oidcCase({ name: 'oidc: web login redirects to the provider', path: `/auth/openid?callback=${callback}`, headerMasks: { location: randomInUrl }, bodyMasks: [randomInUrl] }),
  oidcCase({ name: 'oidc: web login with a client state (400)', path: `/auth/openid?state=abc&callback=${callback}` }),
  oidcCase({ name: 'oidc: web login without a callback (400)', path: '/auth/openid' }),
  oidcCase({ name: 'oidc: web login with a cross-origin callback (400)', path: `/auth/openid?callback=${encodeURIComponent('//evil.example/audiobookshelf/')}` }),
  // `qs` makes a repeated parameter an array: legacy's callback check throws on it.
  oidcCase({ name: 'oidc: web login with a repeated callback (400)', path: `/auth/openid?callback=${callback}&callback=${callback}` }),
  oidcCase({ name: 'oidc: web login with a bracketed callback (400)', path: `/auth/openid?callback[a]=${callback}` }),
  oidcCase({ name: 'oidc: response_type=token (400)', path: '/auth/openid?response_type=token' }),
  oidcCase({ name: 'oidc: mobile login with a bad redirect URI (400)', path: `/auth/openid?response_type=code&redirect_uri=${encodeURIComponent('evil://x')}&code_challenge=abc` }),
  oidcCase({ name: 'oidc: mobile login without a challenge (400)', path: `/auth/openid?response_type=code&redirect_uri=${encodeURIComponent('audiobookshelf://oauth')}` }),
  oidcCase({ name: 'oidc: mobile login with a plain challenge (400)', path: `/auth/openid?response_type=code&redirect_uri=${encodeURIComponent('audiobookshelf://oauth')}&code_challenge=abc&code_challenge_method=plain` }),
  oidcCase({ name: 'oidc: mobile login redirects to the provider', path: `/auth/openid?response_type=code&redirect_uri=${encodeURIComponent('audiobookshelf://oauth')}&state=client-state&code_challenge=abc&code_challenge_method=S256` }),
  // v5 String()s a repeated state into the URL; legacy's LRU kept the array as its key, so no request can redeem it.
  oidcCase({ name: 'oidc: mobile login with a repeated state', path: `/auth/openid?response_type=code&redirect_uri=${encodeURIComponent('audiobookshelf://oauth')}&state=a&state=b&code_challenge=abc&code_challenge_method=S256` }),
  oidcCase({ name: 'oidc: mobile-redirect cannot redeem a repeated state (400)', path: '/auth/openid/mobile-redirect?code=x&state=a%2Cb' }),
  oidcCase({
    name: 'oidc: mobile-redirect answers an HTML redirect body when asked',
    path: "/auth/openid/mobile-redirect?code=a'b&state=html-state",
    headers: { accept: 'text/html, text/plain' },
    setup: [...enableOidc.setup!, { method: 'GET', path: `/auth/openid?response_type=code&redirect_uri=${encodeURIComponent('audiobookshelf://oauth')}&state=html-state&code_challenge=abc`, as: 'anon' }]
  }),
  oidcCase({ name: 'oidc: mobile-redirect with an unknown state (400)', path: '/auth/openid/mobile-redirect?code=x&state=unknown' }),
  oidcCase({ name: 'oidc: mobile-redirect with a repeated state (400)', path: '/auth/openid/mobile-redirect?code=x&state=a&state=b' }),
  oidcCase({ name: 'oidc: callback without a session (web redirect)', path: '/auth/openid/callback?code=x&state=y' }),
  oidcCase({ name: 'oidc: callback without a session (mobile 400)', path: '/auth/openid/callback?code=x&state=y&code_verifier=v' }),
  oidcCase({ name: 'oidc: issuer config as admin', path: `/auth/openid/config?issuer=${encodeURIComponent(issuer)}`, as: 'admin' }),
  oidcCase({ name: 'oidc: issuer config with a trailing slash', path: `/auth/openid/config?issuer=${encodeURIComponent(`${issuer}/`)}`, as: 'admin' }),
  oidcCase({ name: 'oidc: issuer config that is not found (400)', path: `/auth/openid/config?issuer=${encodeURIComponent('{{stubOrigin}}/users-auth/missing')}`, as: 'admin' }),
  oidcCase({ name: 'oidc: issuer config whose document is null (400)', path: `/auth/openid/config?issuer=${encodeURIComponent(`${issuer}/null`)}`, as: 'admin' }),
  oidcCase({ name: 'oidc: issuer config whose document is not JSON', path: `/auth/openid/config?issuer=${encodeURIComponent(`${issuer}/text`)}`, as: 'admin' }),
  oidcCase({ name: 'oidc: issuer config with an unparsable issuer (400)', path: `/auth/openid/config?issuer=${encodeURIComponent('http://[bad')}`, as: 'admin' }),
  oidcCase({ name: 'oidc: issuer config without an issuer (400)', path: '/auth/openid/config', as: 'admin' }),
  oidcCase({ name: 'oidc: issuer config as user (403)', path: `/auth/openid/config?issuer=${encodeURIComponent(issuer)}`, as: 'user' }),
  oidcCase({ name: 'oidc: issuer config as guest (403)', path: `/auth/openid/config?issuer=${encodeURIComponent(issuer)}`, as: 'guest' }),
  oidcCase({ name: 'oidc: issuer config as tagged (403)', path: `/auth/openid/config?issuer=${encodeURIComponent(issuer)}`, as: 'tagged' }),
  oidcCase({ name: 'oidc: issuer config as restricted (403)', path: `/auth/openid/config?issuer=${encodeURIComponent(issuer)}`, as: 'restricted' }),
  // The fixture API key belongs to the admin.
  oidcCase({ name: 'oidc: issuer config with the api key', path: `/auth/openid/config?issuer=${encodeURIComponent(issuer)}`, as: 'apikey' }),
  oidcCase({ name: 'oidc: issuer config as anon (401)', path: `/auth/openid/config?issuer=${encodeURIComponent(issuer)}` }),
  oidcCase({ name: 'oidc: logout after a local login', method: 'POST', path: '/logout' }),
  oidcCase({ name: 'oidc: logout after an openid login answers the end-session URL', method: 'POST', path: '/logout', headers: { cookie: 'auth_method=openid; openid_id_token=the-id-token' } }),
  oidcCase({ name: 'oidc: logout after an openid-mobile login', method: 'POST', path: '/logout', headers: { cookie: 'auth_method=openid-mobile; openid_id_token=the-id-token' } }),

  // The fixture has no OpenID settings: legacy's getClient() throws, Express answers its 500 page; logout has no end-session URL.
  { name: 'oidc: not configured: web login (500)', method: 'GET', path: `/auth/openid?callback=${callback}`, as: 'anon' },
  { name: 'oidc: not configured: callback (500)', method: 'GET', path: '/auth/openid/callback?code=x&state=y', as: 'anon' },
  { name: 'oidc: not configured: logout after an openid login', method: 'POST', path: '/logout', as: 'anon', headers: { cookie: 'auth_method=openid; openid_id_token=the-id-token' } }
]
