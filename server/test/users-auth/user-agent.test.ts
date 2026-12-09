import { describe, expect, test } from 'bun:test'
import { parseUserAgent } from '../../src/services/users-auth/user-agent'

// @ts-expect-error legacy CommonJS, no types
const legacyParseUserAgent = (await import('../../../legacy/server/utils/parsers/parseUserAgent')).default as (ua: string | null | undefined) => unknown

const CHROME_WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
const ANDROID = 'Mozilla/5.0 (Linux; Android 13; SM-G991B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36'

describe('parseUserAgent (legacy utils/parsers/parseUserAgent)', () => {
  test.each([null, undefined, '', 'unparseable'])('%p gives null', (ua) => {
    expect(parseUserAgent(ua)).toBeNull()
    expect(legacyParseUserAgent(ua)).toBeNull()
  })

  test('Chrome on Windows: browser and OS fields in legacy order', () => {
    const info = parseUserAgent(CHROME_WINDOWS)
    expect(info).toEqual({ browserName: 'Chrome', browserVersion: '120.0.0.0', osName: 'Windows', osVersion: '10' })
    expect(Object.keys(info!)).toEqual(['browserName', 'browserVersion', 'osName', 'osVersion'])
    expect(JSON.stringify(info)).toBe(JSON.stringify(legacyParseUserAgent(CHROME_WINDOWS)))
  })

  test('Android phone: deviceType, model, vendor after the OS fields', () => {
    const info = parseUserAgent(ANDROID)
    expect(Object.keys(info!)).toEqual(['browserName', 'browserVersion', 'osName', 'osVersion', 'deviceType', 'model', 'vendor'])
    expect(info).toMatchObject({ osName: 'Android', osVersion: '13', deviceType: 'mobile', model: 'SM-G991B', vendor: 'Samsung' })
    expect(JSON.stringify(info)).toBe(JSON.stringify(legacyParseUserAgent(ANDROID)))
  })
})
