import { describe, expect, spyOn, test } from 'bun:test'
import { logger } from '../../src/lib/logger'
import { REDIRECT_URI_PATTERN } from '../../src/services/users-auth/auth-settings'
import { BASE, login, makeApp, useTempDir } from '../auth/helpers'

useTempDir()

async function setup() {
  const { app, deps } = await makeApp()
  const { user } = (await (await login(app, 'admin')).json()) as { user: { accessToken: string } }
  const patch = async (body: unknown) =>
    (await (
      await app.request(`${BASE}/api/auth-settings`, { method: 'PATCH', headers: { authorization: `Bearer ${user.accessToken}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    ).json()) as { updated: boolean; serverSettings: Record<string, unknown> }
  // The saved `server-settings` row, as a restart would read it before applying defaults.
  const saved = () => JSON.parse(deps.sqlite.query<{ value: string }, []>("SELECT value FROM settings WHERE key = 'server-settings'").get()!.value) as Record<string, unknown>
  return { deps, patch, saved }
}

describe('PATCH /auth-settings (legacy MiscController.updateAuthSettings)', () => {
  test('a change is saved', async () => {
    const { patch, saved } = await setup()
    const res = await patch({ authLoginCustomMessage: '<p>Hi</p><script>x</script>', authOpenIDButtonText: '', authOpenIDMobileRedirectURIs: ['*'], authOpenIDAutoRegister: true })
    expect(res.updated).toBe(true)
    expect(saved()).toMatchObject({ authLoginCustomMessage: '<p>Hi</p>', authOpenIDButtonText: null, authOpenIDMobileRedirectURIs: ['*'], authOpenIDAutoRegister: true })
  })

  test('the answer is the browser settings: no secrets, a time zone', async () => {
    const { patch } = await setup()
    const { serverSettings } = await patch({ authOpenIDClientSecret: 'shh' })
    for (const key of ['tokenSecret', 'authOpenIDClientID', 'authOpenIDClientSecret', 'authOpenIDMobileRedirectURIs', 'authOpenIDGroupClaim', 'authOpenIDAdvancedPermsClaim']) expect(serverSettings).not.toHaveProperty(key)
    expect(typeof serverSettings.timeZone).toBe('string')
  })

  test('auth methods are sorted in place even without a change, as legacy; an invalid list is skipped', async () => {
    const { deps, patch } = await setup()
    deps.settings.serverSettings.authActiveAuthMethods = ['openid', 'local']
    expect((await patch({ authActiveAuthMethods: ['local', 'openid'] })).updated).toBe(false)
    expect(deps.settings.serverSettings.authActiveAuthMethods).toEqual(['local', 'openid'])
    expect((await patch({ authActiveAuthMethods: ['ldap'] })).updated).toBe(false)
    expect((await patch({ authActiveAuthMethods: 'local' })).updated).toBe(false)
    expect(deps.settings.serverSettings.authActiveAuthMethods).toEqual(['local', 'openid'])
  })

  test('a sample permissions value only counts as an update: nothing stored', async () => {
    const { patch, saved } = await setup()
    expect((await patch({ authOpenIDSamplePermissions: 'x' })).updated).toBe(true)
    expect(saved()).not.toHaveProperty('authOpenIDSamplePermissions')
  })
})

describe('GET /auth-settings', () => {
  test('authOpenIDSamplePermissions is legacy User.getSampleAbsPermissions()', async () => {
    const { deps } = await setup()
    const { AuthSettingsService } = await import('../../src/services/users-auth/auth-settings')
    const sample = JSON.parse(new AuthSettingsService({ settings: deps.settings }).get().authOpenIDSamplePermissions as string)
    expect(sample).toEqual({
      canDownload: false, canUpload: false, canDelete: false, canUpdate: false, canAccessExplicitContent: false, canAccessAllLibraries: false,
      canAccessAllTags: false, canCreateEReader: false, tagsAreDenylist: false,
      allowedLibraries: ['5406ba8a-16e1-451d-96d7-4931b0a0d966', '918fd848-7c1d-4a02-818a-847435a879ca'],
      allowedTags: ['ExampleTag', 'AnotherTag', 'ThirdTag']
    })
  })
})

describe('updateAuthSettings resets the OIDC client', () => {
  test('once for a method or authOpenID* change, never for an unrelated one', async () => {
    const { deps, patch } = await setup()
    const reset = spyOn(deps.areas.usersAuth.oidc, 'reset')
    await patch({ authLoginCustomMessage: 'hello' })
    expect(reset).toHaveBeenCalledTimes(0)
    await patch({ authOpenIDButtonText: 'Sign in', authOpenIDClientID: 'c' })
    expect(reset).toHaveBeenCalledTimes(1)
    await patch({ authActiveAuthMethods: ['local', 'openid'] })
    expect(reset).toHaveBeenCalledTimes(2)
    await patch({ authOpenIDButtonText: 'Sign in' }) // no change
    expect(reset).toHaveBeenCalledTimes(2)
  })
})

describe('mobile redirect URI pattern', () => {
  // The same lists are in client/src/lib/redirect-uri.test.ts: both sides must accept the same URIs.
  const ACCEPTED = [
    // what legacy accepts (MiscController.js:726)
    'audiobookshelf://oauth', 'abs://login/callback', 'https://example.com/a/b.c-d_e/', 'a://b//', 'a://b/', 'A_1://x.y-z',
    // upstream #5717: RFC 3986 schemes and the RFC 8252 private-use form
    'com.example.app:/oauth2redirect/example-provider', 'com.example.app:/callback', 'com.example.app://callback', 'my-app+dev://host.example/path/x', 'com.google.android.wear:/3p_auth/com.example.app'
  ]
  const REFUSED = [
    'a://', '://b', 'a:', 'a:/', 'a:b', 'a:///b', 'a:////b', 'a://b?x=1', 'a:/b?x=1', 'a://b/c d', 'a://b/c#', 'a:/b#c', 'a b://c', 'a://b/é', '*', '', 'com.example.app:/a\n', '-a://b', '.a:/b',
    // a web address needs its host
    'https:/example.com/callback', 'HTTP:/example.com',
    // schemes that run script or read local data
    ...['javascript', 'JavaScript', 'vbscript', 'data', 'file', 'blob', 'about', 'filesystem', 'view-source', 'jar'].flatMap((scheme) => [`${scheme}:x`, `${scheme}:/x`, `${scheme}://x/y`]),
    'javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'file:/etc/passwd'
  ]
  test.each(ACCEPTED)('accepts %j', (uri) => expect(REDIRECT_URI_PATTERN.test(uri)).toBe(true))
  test.each(REFUSED)('refuses %j', (uri) => expect(REDIRECT_URI_PATTERN.test(uri)).toBe(false))

  test('accepts every string legacy accepts: all tails up to 6 characters after a scheme and host', () => {
    const legacy = /^\w+:\/\/[\w.-]+(\/[\w./-]*)?$/i // legacy's pattern without its nested `*`, which accepts the same strings
    const alphabet = ['a', '.', '-', '/', '?', ':'] // each character class the pattern treats differently
    let tails = ['']
    for (let length = 1; length <= 6; length++) {
      tails = tails.flatMap((tail) => alphabet.map((ch) => tail + ch))
      for (const tail of tails) if (REDIRECT_URI_PATTERN.test(`a://b${tail}`) !== legacy.test(`a://b${tail}`)) throw new Error(`differs on a://b${tail}`)
    }
  })

  test('a long run of slashes, dots or word characters before a bad character is refused at once', () => {
    const start = performance.now()
    for (const uri of ['a://b' + '/'.repeat(5000), 'a:/b' + '/.'.repeat(5000), 'a'.repeat(5000), 'a.'.repeat(5000) + ':/b/']) expect(REDIRECT_URI_PATTERN.test(uri + '!')).toBe(false)
    expect(performance.now() - start).toBeLessThan(50)
  })

  test('PATCH stores a private-use URI and skips a list with a script URI', async () => {
    const { deps, patch } = await setup()
    await patch({ authOpenIDMobileRedirectURIs: ['com.example.app:/callback'] })
    expect(deps.settings.serverSettings.authOpenIDMobileRedirectURIs).toEqual(['com.example.app:/callback'])
    await patch({ authOpenIDMobileRedirectURIs: ['com.example.app:/callback', 'javascript://x/y'] })
    expect(deps.settings.serverSettings.authOpenIDMobileRedirectURIs).toEqual(['com.example.app:/callback'])
  })
})

describe('auth settings logging', () => {
  test('the client secret never reaches the log (ruling P2-R49); other keys keep legacy text', async () => {
    const { patch } = await setup()
    const debug = spyOn(logger, 'debug')
    try {
      await patch({ authOpenIDClientSecret: 'first-secret', authOpenIDClientID: 'the-client' })
      await patch({ authOpenIDClientSecret: 'second-secret' })
      const lines = debug.mock.calls.map((call) => call.join(' '))
      expect(lines.some((line) => line.includes('secret'))).toBe(false)
      expect(lines).toContain('[MiscController] Updating auth settings key "authOpenIDClientSecret" from "<redacted>" to "<redacted>"')
      expect(lines).toContain('[MiscController] Updating auth settings key "authOpenIDClientID" from "null" to "the-client"')
    } finally {
      debug.mockRestore()
    }
  })
})

