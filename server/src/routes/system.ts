import { Hono } from 'hono'
import type { AppEnv } from '../app'
import { json } from '../http/json'
import { sanitize } from '../lib/sanitize'
import { SERVER_VERSION } from '../version'

/** Routes mounted at the base path; ported from legacy Server.js (`/status`, `/ping`, `/healthcheck`). */
export const systemRoutes = new Hono<AppEnv>()
  .get('/status', async (c) => {
    const { config, settings } = c.get('deps')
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
  // Express `res.sendStatus(200)`: body is the status text.
  .get('/healthcheck', (c) => c.body('OK', 200, { 'content-type': 'text/plain; charset=utf-8' }))
