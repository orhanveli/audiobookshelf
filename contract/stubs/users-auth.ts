// A3 stub OpenID provider, issuer `{{stubOrigin}}/users-auth`. Authorization code flow with PKCE (S256), client_secret_basic,
// RS256 id_tokens signed by a key made at start. `POST /users-auth/identity` (test only) sets who the next /authorize signs in;
// `_forgeSignature: true` there breaks that login's id_token signature; `_alg: 'HS256' | 'none'` signs it with the client
// secret or not at all (default RS256).

export const STUB_CLIENT = { id: 'contract-client', secret: 'contract-secret' }
export const DEFAULT_IDENTITY = { sub: 'stub-sub-1', email: 'oidc@example.com', email_verified: true, preferred_username: 'oidcuser', groups: ['user'] }

const keyPair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])
const publicJwk = { ...(await crypto.subtle.exportKey('jwk', keyPair.publicKey)), kid: 'stub-key', alg: 'RS256', use: 'sig' }

const b64url = (data: string | ArrayBuffer) => Buffer.from(typeof data === 'string' ? data : new Uint8Array(data)).toString('base64url')
async function signJwt(claims: Record<string, unknown>, alg: unknown = 'RS256'): Promise<string> {
  const unsigned = `${b64url(JSON.stringify(alg === 'RS256' ? { alg, typ: 'JWT', kid: 'stub-key' } : { alg, typ: 'JWT' }))}.${b64url(JSON.stringify(claims))}`
  if (alg === 'none') return `${unsigned}.`
  if (alg === 'HS256') {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(STUB_CLIENT.secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
    return `${unsigned}.${b64url(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(unsigned)))}`
  }
  return `${unsigned}.${b64url(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', keyPair.privateKey, new TextEncoder().encode(unsigned)))}`
}

const issuerOf = (req: Request) => `${new URL(req.url).origin}/users-auth`
let nextIdentity: Record<string, unknown> = DEFAULT_IDENTITY
const codes = new Map<string, { challenge: string; redirectUri: string; identity: Record<string, unknown> }>()
const accessTokens = new Map<string, Record<string, unknown>>()

export const routes = {
  'GET /users-auth/.well-known/openid-configuration': (req: Request) => {
    const issuer = issuerOf(req)
    return Response.json({
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      userinfo_endpoint: `${issuer}/userinfo`,
      end_session_endpoint: `${issuer}/logout`,
      jwks_uri: `${issuer}/jwks`,
      id_token_signing_alg_values_supported: ['RS256']
    })
  },
  'POST /users-auth/identity': async (req: Request) => {
    nextIdentity = { ...DEFAULT_IDENTITY, ...((await req.json()) as Record<string, unknown>) }
    return new Response(null, { status: 204 })
  },
  'GET /users-auth/authorize': (req: Request) => {
    const q = new URL(req.url).searchParams
    if (q.get('client_id') !== STUB_CLIENT.id || q.get('response_type') !== 'code' || q.get('code_challenge_method') !== 'S256') return new Response('bad authorization request', { status: 400 })
    const code = crypto.randomUUID()
    codes.set(code, { challenge: q.get('code_challenge')!, redirectUri: q.get('redirect_uri')!, identity: nextIdentity })
    nextIdentity = DEFAULT_IDENTITY
    const back = new URL(q.get('redirect_uri')!)
    back.searchParams.set('code', code)
    back.searchParams.set('state', q.get('state')!)
    return new Response(null, { status: 302, headers: { location: back.toString() } })
  },
  'POST /users-auth/token': async (req: Request) => {
    // RFC 6749 §2.3.1: id and secret are form-urlencoded before Basic: decode, then compare.
    const [id, secret] = Buffer.from((req.headers.get('authorization') ?? '').replace(/^Basic /, ''), 'base64').toString().split(':').map((v) => decodeURIComponent(v.replace(/\+/g, ' ')))
    if (id !== STUB_CLIENT.id || secret !== STUB_CLIENT.secret) return Response.json({ error: 'invalid_client' }, { status: 401 })
    const form = new URLSearchParams(await req.text())
    const grant = codes.get(form.get('code') ?? '')
    codes.delete(form.get('code') ?? '')
    if (!grant || form.get('grant_type') !== 'authorization_code' || form.get('redirect_uri') !== grant.redirectUri) return Response.json({ error: 'invalid_grant' }, { status: 400 })
    const verifier = form.get('code_verifier') ?? ''
    const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
    if (challenge !== grant.challenge) return Response.json({ error: 'invalid_grant', error_description: 'PKCE verification failed' }, { status: 400 })
    const now = Math.floor(Date.now() / 1000)
    const accessToken = crypto.randomUUID()
    const { _forgeSignature, _alg, ...identity } = grant.identity
    accessTokens.set(accessToken, identity)
    const signed = await signJwt({ iss: issuerOf(req), sub: identity.sub, aud: STUB_CLIENT.id, iat: now, exp: now + 300 }, _alg)
    const idToken = _forgeSignature ? signed.slice(0, -4) + (signed.endsWith('AAAA') ? 'BBBB' : 'AAAA') : signed
    return Response.json({ access_token: accessToken, token_type: 'Bearer', expires_in: 300, id_token: idToken })
  },
  'GET /users-auth/userinfo': (req: Request) => {
    const identity = accessTokens.get((req.headers.get('authorization') ?? '').replace(/^Bearer /, ''))
    return identity ? Response.json(identity) : Response.json({ error: 'invalid_token' }, { status: 401 })
  },
  // Discovery documents legacy's axios reads oddly: JSON `null` (reading `.issuer` throws: 400) and a body that is not JSON (kept as text: 200 `{}`).
  'GET /users-auth/null/.well-known/openid-configuration': () => new Response('null', { headers: { 'content-type': 'application/json' } }),
  'GET /users-auth/text/.well-known/openid-configuration': () => new Response('not json', { headers: { 'content-type': 'text/plain' } }),
  'GET /users-auth/jwks': () => Response.json({ keys: [publicJwk] }),
  'GET /users-auth/logout': () => new Response('logged out')
}
