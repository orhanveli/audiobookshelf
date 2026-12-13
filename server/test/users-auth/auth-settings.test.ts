import { describe, expect, spyOn, test } from 'bun:test'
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

