import { Hono } from 'hono'
import type { AppEnv } from '../app'
import type { AppDeps } from '../deps'
import { json } from '../http/json'
import { sendStatus } from '../http/send-status'
import { sanitize } from '../lib/sanitize'
import { SERVER_VERSION } from '../version'

/** Routes mounted at the base path; ported from legacy Server.js (`/status`, `/ping`, `/healthcheck`). */
export function systemRoutes({ config, settings }: AppDeps): Hono<AppEnv> {
  return new Hono<AppEnv>()
    .get('/status', async (c) => {
      const { language, authActiveAuthMethods, authLoginCustomMessage, authOpenIDButtonText, authOpenIDAutoLaunch } = settings.serverSettings
      const isInit = await settings.hasRootUser()
      // Legacy `ServerSettings.authFormData`: OpenID button fields only when openid is an active method.
      const authFormData: Record<string, unknown> = { authLoginCustomMessage: sanitize(authLoginCustomMessage) }
      if (authActiveAuthMethods.includes('openid')) {
        authFormData.authOpenIDButtonText = authOpenIDButtonText
        authFormData.authOpenIDAutoLaunch = authOpenIDAutoLaunch
      }
      const payload: Record<string, unknown> = {
        app: 'audiobookshelf',
        serverVersion: SERVER_VERSION,
        isInit,
        language,
        authMethods: authActiveAuthMethods,
        authFormData
      }
      if (!isInit) {
        payload.ConfigPath = config.configPath
        payload.MetadataPath = config.metadataPath
      }
      return json(c, payload)
    })
    .get('/ping', (c) => json(c, { success: true }))
    .get('/healthcheck', (c) => sendStatus(c, 200))
}
