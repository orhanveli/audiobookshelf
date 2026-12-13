import UAParser from '../../lib/ua-parser.cjs'

export type UserAgentInfo = Partial<Record<'browserName' | 'browserVersion' | 'osName' | 'osVersion' | 'deviceType' | 'model' | 'vendor', string>>

/** Legacy `utils/parsers/parseUserAgent`: the parsed fields that have a value, in legacy order, or null when none has. */
export function parseUserAgent(userAgent: string | null | undefined): UserAgentInfo | null {
  if (!userAgent) return null
  const ua = UAParser(userAgent)
  const fields = {
    browserName: ua.browser.name,
    browserVersion: ua.browser.version,
    osName: ua.os.name,
    osVersion: ua.os.version,
    deviceType: ua.device.type,
    model: ua.device.model,
    vendor: ua.device.vendor
  }
  const info: UserAgentInfo = {}
  for (const [key, value] of Object.entries(fields)) if (value) info[key as keyof UserAgentInfo] = value
  return Object.keys(info).length ? info : null
}
