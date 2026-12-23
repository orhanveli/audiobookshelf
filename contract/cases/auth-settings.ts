import { FIXTURE_USERS } from '../fixtures/users'
import type { ContractCase } from '../src/types'

// Legacy `MiscController.getAuthSettings` / `updateAuthSettings` (`MiscController.js:678-791`).
// An invalid value for a key is logged and skipped, not refused: legacy answers 200 with `updated: false` for it.
// The `settings` table is not compared: its row is one JSON text that always differs in `version` (2.38.0 vs 2.39.0, by design)
// and the harness cannot allow a pointer inside a column. What was saved is pinned by test/users-auth/auth-settings.test.ts.

const version = '/serverSettings/version' // legacy 2.38.0 vs next 2.39.0 by design
const patch = (name: string, body: unknown, extra: Partial<ContractCase> = {}): ContractCase => ({
  name: `auth-settings: ${name}`,
  method: 'PATCH',
  path: '/api/auth-settings',
  as: 'admin',
  body,
  mutates: true,
  pairGroup: 'auth-settings: patch',
  allow: [version],
  ...extra
})

// Never contacted: legacy's OidcAuthStrategy.init and the port only store these.
const oidc = {
  authOpenIDIssuerURL: 'http://127.0.0.1:1/issuer',
  authOpenIDAuthorizationURL: 'http://127.0.0.1:1/authorize',
  authOpenIDTokenURL: 'http://127.0.0.1:1/token',
  authOpenIDUserInfoURL: 'http://127.0.0.1:1/userinfo',
  authOpenIDJwksURL: 'http://127.0.0.1:1/jwks',
  authOpenIDClientID: 'contract-client',
  authOpenIDClientSecret: 'contract-secret'
}
const loginAllow = ['/user/accessToken' /* random jti + iat */, version]
const localDisabled: Partial<ContractCase> = { mutates: true, pairGroup: 'auth-settings: local auth disabled' }

export const cases: ContractCase[] = [
  { name: 'auth-settings: get as admin', method: 'GET', path: '/api/auth-settings', as: 'admin' },
  { name: 'auth-settings: get as root', method: 'GET', path: '/api/auth-settings', as: 'root' },
  { name: 'auth-settings: get as user (403)', method: 'GET', path: '/api/auth-settings', as: 'user' },
  { name: 'auth-settings: get as guest (403)', method: 'GET', path: '/api/auth-settings', as: 'guest' },
  { name: 'auth-settings: get as anon (401)', method: 'GET', path: '/api/auth-settings', as: 'anon' },
  { name: 'auth-settings: get as tagged (403)', method: 'GET', path: '/api/auth-settings', as: 'tagged' },
  { name: 'auth-settings: get as restricted (403)', method: 'GET', path: '/api/auth-settings', as: 'restricted' },
  // The fixture API key belongs to the admin: secrets included, as legacy answers it.
  { name: 'auth-settings: get with the api key', method: 'GET', path: '/api/auth-settings', as: 'apikey' },
  { name: 'auth-settings: patch as user (403)', method: 'PATCH', path: '/api/auth-settings', as: 'user', body: { authOpenIDButtonText: 'x' } },
  { name: 'auth-settings: patch as guest (403)', method: 'PATCH', path: '/api/auth-settings', as: 'guest', body: { authOpenIDButtonText: 'x' } },
  { name: 'auth-settings: patch as anon (401)', method: 'PATCH', path: '/api/auth-settings', as: 'anon', body: { authOpenIDButtonText: 'x' } },

  // Composed: each case sees the settings the earlier ones left.
  patch('patch with a valid change', {
    authLoginCustomMessage: '<p>Welcome</p><script>alert(1)</script><a href="javascript:x">y</a>',
    authOpenIDButtonText: '',
    authOpenIDMatchExistingBy: 'email',
    authOpenIDAutoLaunch: 'yes', // not a boolean: skipped
    authOpenIDGroupClaim: 5, // not a string or null: skipped
    authOpenIDSubfolderForRedirectURLs: '',
    unknownKey: 'ignored'
  }),
  patch('patch with no change', { authOpenIDMatchExistingBy: 'email', authOpenIDAutoRegister: false }),
  patch('patch with a custom message that sanitizes to nothing', { authLoginCustomMessage: '<script>x</script>' }),
  patch('patch with an unsupported auth method', { authActiveAuthMethods: ['ldap'] }),
  patch('patch with an empty auth method list', { authActiveAuthMethods: [] }),
  patch('patch with auth methods that are not an array', { authActiveAuthMethods: 'local' }),
  patch('patch with a bad mobile redirect URI', { authOpenIDMobileRedirectURIs: ['not a uri'] }),
  patch('patch with * and another mobile redirect URI', { authOpenIDMobileRedirectURIs: ['*', 'abs://callback'] }),
  patch('patch with mobile redirect URIs that are not an array', { authOpenIDMobileRedirectURIs: 'abs://callback' }),
  // `my-app://host` and `com.example.app:/path` differ on purpose (upstream #5717): server/test/users-auth/auth-settings.test.ts
  patch('patch with valid mobile redirect URIs', { authOpenIDMobileRedirectURIs: ['abs://callback', 'https://host.example/path/x'] }),
  patch('patch with * alone', { authOpenIDMobileRedirectURIs: ['*'] }),
  patch('patch with booleans', { authOpenIDAutoLaunch: true, authOpenIDAutoRegister: true }),
  patch('patch with an array body', [1, 2]),
  { name: 'auth-settings: get after the patches', method: 'GET', path: '/api/auth-settings', as: 'admin', mutates: true, pairGroup: 'auth-settings: patch' },

  // Carried from Plan 1: with only openid active, POST /login ends in the Express 500 page; re-enabling local brings it back.
  {
    name: 'auth-settings: login with local auth disabled (500)',
    method: 'POST',
    path: '/login',
    as: 'anon',
    body: FIXTURE_USERS.user,
    setup: [{ method: 'PATCH', path: '/api/auth-settings', as: 'admin', body: { authActiveAuthMethods: ['openid'], ...oidc } }],
    ...localDisabled
  },
  {
    name: 'auth-settings: login after local auth is enabled again',
    method: 'POST',
    path: '/login',
    as: 'anon',
    body: FIXTURE_USERS.user,
    setup: [{ method: 'PATCH', path: '/api/auth-settings', as: 'admin', body: { authActiveAuthMethods: ['local', 'openid'] } }],
    ...localDisabled,
    allow: loginAllow
  }
]
