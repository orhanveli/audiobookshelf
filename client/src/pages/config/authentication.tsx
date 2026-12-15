import { useEffect, useState } from 'react'
import { fetchOpenIdConfig, updateAuthSettings, useAuthSettings } from '@/api/auth-settings'
import type { AuthSettings } from '@/api/types/config-b'
import { SettingsContent } from '@/components/app/SettingsContent'
import { Btn } from '@/components/ui/Btn'
import { Checkbox } from '@/components/ui/Checkbox'
import { Dropdown } from '@/components/ui/Dropdown'
import { MultiSelect } from '@/components/ui/MultiSelect'
import { RichTextEditor } from '@/components/ui/RichTextEditor'
import { TextInputWithLabel } from '@/components/ui/TextInputWithLabel'
import { ToggleSwitch } from '@/components/ui/ToggleSwitch'
import { Tooltip } from '@/components/ui/Tooltip'
import { routerBasePath } from '@/config'
import { ApiError } from '@/lib/http'
import { useStrings } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { useSession } from '@/stores/session'
import './authentication.css'

const matchingExistingOptions = [
  { text: 'Do not match', value: '' },
  { text: 'Match by email', value: 'email' },
  { text: 'Match by username', value: 'username' }
]

const isValidRedirectURI = (uri: string) => /^\w+:\/\/[\w.-]+(\/[\w./-]*)*$/i.test(uri)
const isValidClaim = (claim: string) => claim === '' || /^[a-zA-Z][a-zA-Z0-9_-]*$/i.test(claim)

/** Legacy `validateOpenID`: one toast per problem, in legacy order. */
function validateOpenID(s: AuthSettings): boolean {
  const errors: string[] = []
  const required: [keyof AuthSettings, string][] = [
    ['authOpenIDIssuerURL', 'Issuer URL'],
    ['authOpenIDAuthorizationURL', 'Authorize URL'],
    ['authOpenIDTokenURL', 'Token URL'],
    ['authOpenIDUserInfoURL', 'Userinfo URL'],
    ['authOpenIDJwksURL', 'JWKS URL'],
    ['authOpenIDClientID', 'Client ID'],
    ['authOpenIDClientSecret', 'Client Secret'],
    ['authOpenIDTokenSigningAlgorithm', 'Signing Algorithm']
  ]
  for (const [key, label] of required) if (!s[key]) errors.push(`${label} required`)

  const uris = s.authOpenIDMobileRedirectURIs
  if (uris.includes('*') && uris.length > 1) errors.push('Mobile Redirect URIs: Asterisk (*) must be the only entry if used')
  else for (const uri of uris) if (uri !== '*' && !isValidRedirectURI(uri)) errors.push(`Mobile Redirect URIs: Invalid URI ${uri}`)

  if (!isValidClaim(s.authOpenIDGroupClaim)) errors.push('Group Claim: Invalid claim name')
  if (!isValidClaim(s.authOpenIDAdvancedPermsClaim)) errors.push('Advanced Permission Claim: Invalid claim name')
  errors.forEach((e) => toast.error(e))
  return !errors.length
}

/** Legacy `pages/config/authentication.vue`. The route loader fetches the settings; non-admins are redirected. */
export function Page() {
  const strings = useStrings()
  const { data: authSettings } = useAuthSettings()
  const setServerSettings = useSession((s) => s.setServerSettings)
  const [enableLocalAuth, setEnableLocalAuth] = useState(false)
  const [enableOpenIDAuth, setEnableOpenIDAuth] = useState(false)
  const [showCustomLoginMessage, setShowCustomLoginMessage] = useState(false)
  const [savingSettings, setSavingSettings] = useState(false)
  const [signingAlgorithms, setSigningAlgorithms] = useState<string[]>([])
  const [settings, setSettings] = useState<AuthSettings | null>(null)
  const set = (patch: Partial<AuthSettings>) => setSettings((s) => (s ? { ...s, ...patch } : s))

  // Legacy `init` on mount, from the settings `asyncData` loaded.
  useEffect(() => {
    if (!authSettings || settings) return
    setSettings({ ...authSettings, authOpenIDSubfolderForRedirectURLs: authSettings.authOpenIDSubfolderForRedirectURLs === undefined ? routerBasePath : authSettings.authOpenIDSubfolderForRedirectURLs })
    const methods = authSettings.authActiveAuthMethods || []
    setEnableLocalAuth(methods.includes('local'))
    setEnableOpenIDAuth(methods.includes('openid'))
    setShowCustomLoginMessage(!!authSettings.authLoginCustomMessage)
  }, [authSettings, settings])

  if (!settings) return null

  const subfolderOptions = [{ text: 'None', value: '' }, ...(routerBasePath ? [{ text: routerBasePath, value: routerBasePath }] : [])]
  const subfolder = settings.authOpenIDSubfolderForRedirectURLs || ''
  const webCallbackURL = `https://<your.server.com>${subfolder}/auth/openid/callback`
  const mobileAppCallbackURL = `https://<your.server.com>${subfolder}/auth/openid/mobile-redirect`

  const autoPopulateOIDCClick = async () => {
    if (!settings.authOpenIDIssuerURL) return void toast.error('Issuer URL required')
    let issuerUrl = settings.authOpenIDIssuerURL
    if (issuerUrl.endsWith('/')) issuerUrl = issuerUrl.slice(0, -1)
    // If the full config path is on the issuer url then remove it
    let current = settings
    if (issuerUrl.endsWith('/.well-known/openid-configuration')) {
      issuerUrl = issuerUrl.replace('/.well-known/openid-configuration', '')
      current = { ...current, authOpenIDIssuerURL: settings.authOpenIDIssuerURL.replace('/.well-known/openid-configuration', '') }
      setSettings(current)
    }

    try {
      const data = await fetchOpenIdConfig(issuerUrl)
      const patch: Partial<AuthSettings> = {}
      if (data.issuer) patch.authOpenIDIssuerURL = data.issuer
      if (data.authorization_endpoint) patch.authOpenIDAuthorizationURL = data.authorization_endpoint
      if (data.token_endpoint) patch.authOpenIDTokenURL = data.token_endpoint
      if (data.userinfo_endpoint) patch.authOpenIDUserInfoURL = data.userinfo_endpoint
      if (data.end_session_endpoint) patch.authOpenIDLogoutURL = data.end_session_endpoint
      if (data.jwks_uri) patch.authOpenIDJwksURL = data.jwks_uri
      const algorithms = data.id_token_signing_alg_values_supported
      if (algorithms) {
        if (!Array.isArray(algorithms) || !algorithms.length) {
          console.warn('Invalid id_token_signing_alg_values_supported from openid-configuration', algorithms)
          setSigningAlgorithms([])
        } else {
          setSigningAlgorithms(algorithms)
          // Keep the selected algorithm when the issuer still supports it, otherwise pick the first supported one.
          if (!algorithms.includes(current.authOpenIDTokenSigningAlgorithm)) patch.authOpenIDTokenSigningAlgorithm = algorithms[0]
        }
      }
      set(patch)
    } catch (error) {
      console.error('Failed to receive data', error)
      toast.error((error instanceof ApiError && typeof error.data === 'string' && error.data) || 'Unknown error')
    }
  }

  const saveSettings = async () => {
    if (!enableLocalAuth && !enableOpenIDAuth) return void toast.error('Must have at least one authentication method enabled')
    if (enableOpenIDAuth && !validateOpenID(settings)) return

    const body: AuthSettings = { ...settings, authActiveAuthMethods: [...(enableLocalAuth ? ['local'] : []), ...(enableOpenIDAuth ? ['openid'] : [])] }
    if (!showCustomLoginMessage || !body.authLoginCustomMessage?.trim()) body.authLoginCustomMessage = null
    setSettings(body)

    setSavingSettings(true)
    try {
      const data = await updateAuthSettings(body)
      setServerSettings(data.serverSettings)
      if (data.updated) toast.success(strings.ToastServerSettingsUpdateSuccess)
      else toast.info(strings.MessageNoUpdatesWereNecessary)
    } catch (error) {
      console.error('Failed to update server settings', error)
      toast.error(strings.ToastFailedToUpdate)
    } finally {
      setSavingSettings(false)
    }
  }

  const text = (key: keyof AuthSettings, label: string, extra: { placeholder?: string; className?: string } = {}) => <TextInputWithLabel value={settings[key] as string | null} onChange={(v) => set({ [key]: v })} disabled={savingSettings} label={label} {...extra} />

  return (
    <div id="authentication-settings">
      <SettingsContent headerText={strings.HeaderAuthentication}>
        <div className="w-full border border-white/10 rounded-xl p-4 my-4 bg-primary/25">
          <div className="flex items-center">
            <Checkbox value={showCustomLoginMessage} onChange={setShowCustomLoginMessage} checkboxBg="bg" ariaLabel={strings.HeaderCustomMessageOnLogin} />
            <p className="text-lg pl-4">{strings.HeaderCustomMessageOnLogin}</p>
          </div>
          {showCustomLoginMessage && (
            <div className="w-full pt-4">
              <RichTextEditor value={settings.authLoginCustomMessage} onChange={(authLoginCustomMessage) => set({ authLoginCustomMessage })} />
            </div>
          )}
        </div>

        <div className="w-full border border-white/10 rounded-xl p-4 my-4 bg-primary/25">
          <div className="flex items-center">
            <Checkbox value={enableLocalAuth} onChange={setEnableLocalAuth} checkboxBg="bg" ariaLabel={strings.HeaderPasswordAuthentication} />
            <p className="text-lg pl-4">{strings.HeaderPasswordAuthentication}</p>
          </div>
        </div>

        <div className="w-full border border-white/10 rounded-xl p-4 my-4 bg-primary/25">
          <div className="flex items-center">
            <Checkbox value={enableOpenIDAuth} onChange={setEnableOpenIDAuth} checkboxBg="bg" ariaLabel={strings.HeaderOpenIDConnectAuthentication} />
            <p className="text-lg pl-4">{strings.HeaderOpenIDConnectAuthentication}</p>
            <Tooltip html text={strings.LabelClickForMoreInfo} className="inline-flex ml-2">
              <a href="https://audiobookshelf.org/docs/documentation/server-management/oidc-authentication" target="_blank" rel="noreferrer" className="inline-flex" aria-label={strings.LabelClickForMoreInfo}>
                <span className="material-symbols text-xl w-5 text-gray-200">help_outline</span>
              </a>
            </Tooltip>
          </div>

          {enableOpenIDAuth && (
            <div className="flex flex-wrap pt-4">
              <div className="w-full flex items-center mb-2">
                <div className="grow">{text('authOpenIDIssuerURL', 'Issuer URL')}</div>
                <div className="w-36 mx-1 mt-[1.375rem]">
                  <Btn className="h-[2.375rem] text-sm inline-flex items-center justify-center w-full" type="button" paddingY={0} paddingX={4} onClick={(e) => (e.stopPropagation(), void autoPopulateOIDCClick())}>
                    <span className="material-symbols text-base">auto_fix_high</span>
                    <span className="whitespace-nowrap break-keep pl-1">Auto-populate</span>
                  </Btn>
                </div>
              </div>

              {text('authOpenIDAuthorizationURL', 'Authorize URL', { className: 'mb-2' })}
              {text('authOpenIDTokenURL', 'Token URL', { className: 'mb-2' })}
              {text('authOpenIDUserInfoURL', 'Userinfo URL', { className: 'mb-2' })}
              {text('authOpenIDJwksURL', 'JWKS URL', { className: 'mb-2' })}
              {text('authOpenIDLogoutURL', 'Logout URL', { className: 'mb-2' })}
              {text('authOpenIDClientID', 'Client ID', { className: 'mb-2' })}
              {text('authOpenIDClientSecret', 'Client Secret', { className: 'mb-2' })}

              {signingAlgorithms.length ? <Dropdown value={settings.authOpenIDTokenSigningAlgorithm} onChange={(v) => set({ authOpenIDTokenSigningAlgorithm: v })} items={signingAlgorithms} label="Signing Algorithm" disabled={savingSettings} className="mb-2" /> : text('authOpenIDTokenSigningAlgorithm', 'Signing Algorithm', { className: 'mb-2' })}

              <MultiSelect value={settings.authOpenIDMobileRedirectURIs} onChange={(v) => set({ authOpenIDMobileRedirectURIs: v })} items={settings.authOpenIDMobileRedirectURIs} label={strings.LabelMobileRedirectURIs} className="mb-2" menuDisabled disabled={savingSettings} />
              {/* i18n string HTML (legacy v-html); no user data. */}
              <p className="sm:pl-4 text-sm text-gray-300 mb-2" dangerouslySetInnerHTML={{ __html: strings.LabelMobileRedirectURIsDescription }} />

              <div className="flex sm:items-center flex-col sm:flex-row pt-1 mb-2">
                <div className="w-44">
                  <Dropdown value={subfolder} onChange={(v) => set({ authOpenIDSubfolderForRedirectURLs: v })} small items={subfolderOptions} label={strings.LabelWebRedirectURLsSubfolder} disabled={savingSettings} />
                </div>
                <div className="mt-2 sm:mt-5">
                  <p className="sm:pl-4 text-sm text-gray-300">{strings.LabelWebRedirectURLsDescription}</p>
                  <p className="sm:pl-4 text-sm text-gray-300 mb-2">
                    <code>{webCallbackURL}</code>
                    <br />
                    <code>{mobileAppCallbackURL}</code>
                  </p>
                </div>
              </div>

              {text('authOpenIDButtonText', strings.LabelButtonText, { className: 'mb-2' })}

              <div className="flex sm:items-center flex-col sm:flex-row pt-1 mb-2">
                <div className="w-44">
                  {/* Legacy option value `null`; the dropdown keys on strings, so '' stands for it and is sent back as null. */}
                  <Dropdown value={settings.authOpenIDMatchExistingBy ?? ''} onChange={(v) => set({ authOpenIDMatchExistingBy: v || null })} small items={matchingExistingOptions} label={strings.LabelMatchExistingUsersBy} disabled={savingSettings} />
                </div>
                <p className="sm:pl-4 text-sm text-gray-300 mt-2 sm:mt-5">{strings.LabelMatchExistingUsersByDescription}</p>
              </div>

              <div className="flex items-center py-4 px-1 w-full">
                <ToggleSwitch labeledBy="auto-redirect-toggle" value={settings.authOpenIDAutoLaunch} onChange={(v) => set({ authOpenIDAutoLaunch: v })} disabled={savingSettings} />
                <p id="auto-redirect-toggle" className="pl-4 whitespace-nowrap">
                  {strings.LabelAutoLaunch}
                </p>
                <p className="pl-4 text-sm text-gray-300" dangerouslySetInnerHTML={{ __html: strings.LabelAutoLaunchDescription }} />
              </div>

              <div className="flex items-center py-4 px-1 w-full">
                <ToggleSwitch labeledBy="auto-register-toggle" value={settings.authOpenIDAutoRegister} onChange={(v) => set({ authOpenIDAutoRegister: v })} disabled={savingSettings} />
                <p id="auto-register-toggle" className="pl-4 whitespace-nowrap">
                  {strings.LabelAutoRegister}
                </p>
                <p className="pl-4 text-sm text-gray-300">{strings.LabelAutoRegisterDescription}</p>
              </div>

              <p className="pt-6 mb-4 px-1">{strings.LabelOpenIDClaims}</p>

              <div className="flex flex-col sm:flex-row mb-4">
                <div className="w-44 min-w-44">{text('authOpenIDGroupClaim', 'Group Claim', { placeholder: 'groups' })}</div>
                <p className="sm:pl-4 pt-2 sm:pt-0 text-sm text-gray-300" dangerouslySetInnerHTML={{ __html: strings.LabelOpenIDGroupClaimDescription }} />
              </div>

              <div className="flex flex-col sm:flex-row mb-4">
                <div className="w-44 min-w-44">{text('authOpenIDAdvancedPermsClaim', 'Advanced Permission Claim', { placeholder: 'abspermissions' })}</div>
                <div className="sm:pl-4 pt-2 sm:pt-0 text-sm text-gray-300">
                  <p dangerouslySetInnerHTML={{ __html: strings.LabelOpenIDAdvancedPermsClaimDescription }} />
                  {/* Legacy interpolated the object: Vue prints it as 2-space JSON. */}
                  <pre className="text-pre-wrap mt-2">{JSON.stringify(settings.authOpenIDSamplePermissions, null, 2)}</pre>
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="w-full flex items-center justify-between p-4">
          {enableOpenIDAuth && <p className="text-sm text-warning">{strings.MessageAuthenticationOIDCChangesRestart}</p>}
          {/* Legacy `class="text-base"` lost to the button's own `text-sm` (CSS order); `Btn`'s tailwind-merge would keep it. */}
          <Btn color="bg-success" paddingX={8} small loading={savingSettings} onClick={saveSettings}>
            {strings.ButtonSave}
          </Btn>
        </div>
      </SettingsContent>
    </div>
  )
}
