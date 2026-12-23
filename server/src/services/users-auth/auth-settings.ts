import { sanitize } from '../../lib/sanitize'
import { logger } from '../../lib/logger'
import type { ServerSettings, SettingsService } from '../settings'

/** Legacy `ServerSettings.supportedAuthMethods`. */
export const SUPPORTED_AUTH_METHODS = ['local', 'openid']

/** Legacy `User.permissionMapping`: the advanced-permissions claim's keys and the user permission each one sets. */
export const PERMISSION_MAPPING = {
  canDownload: 'download',
  canUpload: 'upload',
  canDelete: 'delete',
  canUpdate: 'update',
  canAccessExplicitContent: 'accessExplicitContent',
  canAccessAllLibraries: 'accessAllLibraries',
  canAccessAllTags: 'accessAllTags',
  canCreateEReader: 'createEreader',
  tagsAreDenylist: 'selectedTagsNotAccessible',
  allowedLibraries: 'librariesAccessible',
  allowedTags: 'itemTagsSelected'
} as const

/** Legacy `User.getSampleAbsPermissions()`: every permission false, sample arrays for the two lists, pretty-printed. */
function sampleAbsPermissions(): string {
  const sample: Record<string, unknown> = {}
  for (const key of Object.keys(PERMISSION_MAPPING)) {
    sample[key] = key === 'allowedLibraries' ? ['5406ba8a-16e1-451d-96d7-4931b0a0d966', '918fd848-7c1d-4a02-818a-847435a879ca'] : key === 'allowedTags' ? ['ExampleTag', 'AnotherTag', 'ThirdTag'] : false
  }
  return JSON.stringify(sample, null, 2)
}

/**
 * What may go on the mobile redirect list: `scheme://host[/path]` as in legacy (`MiscController.js:726`), and the private-use form
 * `com.example.app:/path` of RFC 8252 (upstream #5717). Schemes that run script or read local data are refused, and http(s) without
 * a host. No nested `*`: legacy's backtracks exponentially (porting/users-auth.md). Same pattern: client/src/lib/redirect-uri.ts.
 */
export const REDIRECT_URI_PATTERN = /^(?!(?:javascript|vbscript|data|file|blob|about|filesystem|view-source|jar):|https?:\/(?!\/))\w[\w+.-]*:(?:\/\/[\w.-]+(?:\/[\w./-]*)?|\/[\w.-][\w./-]*)$/i
const isValidRedirectURI = (uri: unknown) => typeof uri === 'string' && REDIRECT_URI_PATTERN.test(uri)

export class AuthSettingsService {
  constructor(private readonly deps: { settings: SettingsService; oidc?: { reset(): void } }) {}

  /** Legacy `ServerSettings.authenticationSettings` (`GET /auth-settings`), secrets included: admins only. */
  get(): Record<string, unknown> {
    const s = this.deps.settings.serverSettings
    return {
      authLoginCustomMessage: s.authLoginCustomMessage,
      authActiveAuthMethods: s.authActiveAuthMethods,
      authOpenIDIssuerURL: s.authOpenIDIssuerURL,
      authOpenIDAuthorizationURL: s.authOpenIDAuthorizationURL,
      authOpenIDTokenURL: s.authOpenIDTokenURL,
      authOpenIDUserInfoURL: s.authOpenIDUserInfoURL,
      authOpenIDJwksURL: s.authOpenIDJwksURL,
      authOpenIDLogoutURL: s.authOpenIDLogoutURL,
      authOpenIDClientID: s.authOpenIDClientID,
      authOpenIDClientSecret: s.authOpenIDClientSecret,
      authOpenIDTokenSigningAlgorithm: s.authOpenIDTokenSigningAlgorithm,
      authOpenIDButtonText: s.authOpenIDButtonText,
      authOpenIDAutoLaunch: s.authOpenIDAutoLaunch,
      authOpenIDAutoRegister: s.authOpenIDAutoRegister,
      authOpenIDMatchExistingBy: s.authOpenIDMatchExistingBy,
      authOpenIDMobileRedirectURIs: s.authOpenIDMobileRedirectURIs,
      authOpenIDGroupClaim: s.authOpenIDGroupClaim,
      authOpenIDAdvancedPermsClaim: s.authOpenIDAdvancedPermsClaim,
      authOpenIDSubfolderForRedirectURLs: s.authOpenIDSubfolderForRedirectURLs,
      authOpenIDSamplePermissions: sampleAbsPermissions()
    }
  }

  /**
   * Legacy `MiscController.updateAuthSettings`: each known key is checked and an invalid value is logged and skipped (not refused).
   * Saves when something changed. `/login` reads `authActiveAuthMethods` live; OIDC drops its cached client (`reset()`).
   */
  async update(patch: unknown): Promise<{ updated: boolean; serverSettings: unknown } | { error: string }> {
    if (patch === null || typeof patch !== 'object') return { error: 'Invalid auth settings update object' }
    const update = patch as Record<string, unknown>
    const settings = this.deps.settings.serverSettings as ServerSettings & Record<string, unknown>
    const current = this.get()
    const originalMethods = [...settings.authActiveAuthMethods]
    let hasUpdates = false
    let oidcChanged = false

    for (const key in current) {
      if (update[key] === undefined) continue
      if (key === 'authActiveAuthMethods') {
        const value = update[key] as { filter?: unknown }
        const methods = typeof value?.filter === 'function' ? (value as unknown[]).filter((m) => SUPPORTED_AUTH_METHODS.includes(m as string)) : undefined
        if (Array.isArray(methods) && methods.length) {
          methods.sort()
          settings.authActiveAuthMethods.sort() // in place, as legacy: the answer shows the sorted list even without a change
          if (methods.join() !== settings.authActiveAuthMethods.join()) {
            logger.debug(`[MiscController] Updating auth settings key "authActiveAuthMethods" from "${settings.authActiveAuthMethods.join()}" to "${methods.join()}"`)
            settings.authActiveAuthMethods = methods as string[]
            hasUpdates = oidcChanged = true
          }
        } else {
          logger.warn(`[MiscController] Invalid value for authActiveAuthMethods`)
        }
      } else if (key === 'authOpenIDMobileRedirectURIs') {
        const uris = update[key]
        if (!Array.isArray(uris) || (uris.includes('*') && uris.length > 1) || uris.some((uri) => uri !== '*' && !isValidRedirectURI(uri))) {
          logger.warn(`[MiscController] Invalid value for authOpenIDMobileRedirectURIs`)
          continue
        }
        const stored = settings.authOpenIDMobileRedirectURIs
        if (stored.some((uri) => !uris.includes(uri)) || uris.some((uri) => !stored.includes(uri))) {
          logger.debug(`[MiscController] Updating auth settings key "${key}" from "${stored}" to "${uris}"`)
          settings.authOpenIDMobileRedirectURIs = uris
          hasUpdates = oidcChanged = true
        }
      } else {
        const type = typeof update[key]
        if (key === 'authOpenIDAutoLaunch' || key === 'authOpenIDAutoRegister') {
          if (type !== 'boolean') {
            logger.warn(`[MiscController] Invalid value for ${key}. Expected boolean`)
            continue
          }
        } else if (update[key] !== null && type !== 'string') {
          logger.warn(`[MiscController] Invalid value for ${key}. Expected string or null`)
          continue
        }
        let value = update[key]
        if (value === '' && key !== 'authOpenIDSubfolderForRedirectURLs') value = null
        if (key === 'authLoginCustomMessage' && value) value = sanitize(value) || null
        let currentValue = current[key]
        if (currentValue === '' && key !== 'authOpenIDSubfolderForRedirectURLs') currentValue = null
        if (value !== currentValue) {
          // Ruling P2-R49: legacy logs the old and new client secret here; the port redacts both.
          const shown = (v: unknown) => (key === 'authOpenIDClientSecret' && v !== null ? '<redacted>' : v)
          logger.debug(`[MiscController] Updating auth settings key "${key}" from "${shown(currentValue)}" to "${shown(value)}"`)
          // Legacy sets the sample on the settings object, where nothing reads or saves it: it only counts as an update.
          if (key !== 'authOpenIDSamplePermissions') settings[key] = value
          hasUpdates = true
          if (key.startsWith('authOpenID') && key !== 'authOpenIDSamplePermissions') oidcChanged = true
        }
      }
    }

    if (hasUpdates) {
      await this.deps.settings.save()
      // Legacy only re-creates the client when the active methods change (use/unuseAuthStrategy); any OIDC field change resets it here.
      if (oidcChanged) this.deps.oidc?.reset()
      for (const method of SUPPORTED_AUTH_METHODS) {
        const active = settings.authActiveAuthMethods.includes(method)
        if (originalMethods.includes(method) && !active) logger.info(`[MiscController] Disabling active auth method "${method}"`)
        else if (!originalMethods.includes(method) && active) logger.info(`[MiscController] Enabling active auth method "${method}"`)
      }
    }
    return { updated: hasUpdates, serverSettings: this.deps.settings.toJSONForBrowser() }
  }
}
