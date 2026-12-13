import { describe, expect, test } from 'bun:test'
import { readOidcSession, signOidcSession } from '../../src/http/oidc-cookies'
import { OidcService, type OidcDeps } from '../../src/services/users-auth/oidc'

// Legacy `OidcAuthStrategy.isValidWebCallbackUrl` (`OidcAuthStrategy.js:526-561`): same origin, inside the router base path.
const service = new OidcService({ config: { routerBasePath: '/audiobookshelf' } } as unknown as OidcDeps)
const origin = { origin: 'https://abs.example', protocol: 'https', host: 'abs.example' }

describe('isValidWebCallbackUrl', () => {
  test.each([['//evil.example'], ['/\\evil.example'], ['https://other.origin/audiobookshelf/'], ['/notbase/x'], ['/audiobookshelf'], ['/%2F%2Fevil.example'], ['javascript:alert(1)'], ['']])('%p is rejected', (url) => {
    expect(service.isValidWebCallbackUrl(url, origin)).toBe(false)
  })

  test.each([['/audiobookshelf/login'], ['https://abs.example/audiobookshelf/login?x=1']])('%p is accepted', (url) => {
    expect(service.isValidWebCallbackUrl(url, origin)).toBe(true)
  })
})

describe('client_secret_basic', () => {
  test('encodes the client id and secret like openid-client v5 (only encodeURIComponent, %20 as +)', async () => {
    let header = ''
    const fetchSpy = async (_url: unknown, init?: RequestInit) => {
      header = new Headers(init?.headers).get('authorization') ?? ''
      return Response.json({ error: 'invalid_client' }, { status: 401 })
    }
    const settings = {
      serverSettings: {
        authOpenIDIssuerURL: 'https://idp.example',
        authOpenIDAuthorizationURL: 'https://idp.example/authorize',
        authOpenIDTokenURL: 'https://idp.example/token',
        authOpenIDUserInfoURL: 'https://idp.example/userinfo',
        authOpenIDJwksURL: 'https://idp.example/jwks',
        authOpenIDClientID: 'my-client_id.x',
        authOpenIDClientSecret: "s e(c)r*t'~!",
        authOpenIDTokenSigningAlgorithm: 'RS256',
        authActiveAuthMethods: ['openid']
      }
    }
    const oidc = new OidcService({ config: { routerBasePath: '/audiobookshelf' }, settings } as unknown as OidcDeps)
    const session = JSON.stringify({ key: 'oidc:idp.example', state: 's', response_type: 'code', code_verifier: 'v'.repeat(43), sso_redirect_uri: 'https://abs.example/audiobookshelf/auth/openid/callback' })
    const realFetch = globalThis.fetch
    globalThis.fetch = fetchSpy as typeof fetch
    try {
      await oidc.handleCallback({ code: 'c', state: 's' }, { oidc_session: session }, origin, { ip: '127.0.0.1' })
    } finally {
      globalThis.fetch = realFetch
    }
    expect(Buffer.from(header.replace('Basic ', ''), 'base64').toString()).toBe("my-client_id.x:s+e(c)r*t'~!")
  })
})

describe('mobile login sessions', () => {
  test('at 10 000 pending sessions the oldest is dropped; a session is read once', () => {
    const oidc = new OidcService({} as OidcDeps)
    const set = (oidc as unknown as { setMobileSession(state: string, uri: string): void }).setMobileSession.bind(oidc)
    for (let i = 0; i <= 10_000; i++) set(`s${i}`, 'audiobookshelf://oauth')
    expect(oidc.handleMobileRedirect({ state: 's0', code: 'c' })).toMatchObject({ status: 400, body: 'State parameter mismatch' })
    expect(oidc.handleMobileRedirect({ state: 's1', code: 'c' })).toMatchObject({ redirect: 'audiobookshelf://oauth?code=c&state=s1' })
    expect(oidc.handleMobileRedirect({ state: 's1', code: 'c' })).toMatchObject({ status: 400 })
  })
})

describe('query values that qs makes arrays or objects', () => {
  test('a non-string callback is invalid (legacy throws on callbackUrl.startsWith)', () => {
    expect(service.isValidWebCallbackUrl(['/audiobookshelf/login', '/audiobookshelf/login'], origin)).toBe(false)
    expect(service.isValidWebCallbackUrl({ a: '/audiobookshelf/login' }, origin)).toBe(false)
  })

  test('a non-string mobile-redirect state matches no session', () => {
    expect(service.handleMobileRedirect({ state: ['a', 'b'], code: 'c' })).toMatchObject({ status: 400, body: 'State parameter mismatch' })
  })
})

describe('oidc_session signing', () => {
  test('round trip; a tampered, expired or unsigned value is no session; no secret signs nothing', () => {
    const value = signOidcSession('secret', '{"key":"k"}', 1000)
    expect(readOidcSession('secret', value, 2000)).toBe('{"key":"k"}')
    expect(readOidcSession('other', value, 2000)).toBeUndefined()
    expect(readOidcSession('secret', value, 1000 + 10 * 60 * 1000)).toBeUndefined()
    expect(readOidcSession('secret', value.replace(/^./, (ch) => (ch === 'A' ? 'B' : 'A')), 2000)).toBeUndefined()
    expect(readOidcSession('', signOidcSession('x', '{}', 0).split('.')[0] + '.' + '', 0)).toBeUndefined()
    expect(() => signOidcSession('', '{}')).toThrow()
  })
})
