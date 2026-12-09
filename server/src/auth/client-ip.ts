import { isIP } from 'node:net'

// Same headers and order as legacy/server/libs/requestIp (request-ip).
const IP_HEADERS = ['x-client-ip', 'x-forwarded-for', 'cf-connecting-ip', 'fastly-client-ip', 'true-client-ip', 'x-real-ip', 'x-cluster-client-ip', 'x-forwarded', 'forwarded-for', 'forwarded']

const isIp = (value: string | undefined): value is string => !!value && isIP(value) !== 0

/** First valid IP of an `x-forwarded-for` list; `ip:port` entries (Azure) keep only the IP, like request-ip. */
function fromForwardedFor(value: string): string | undefined {
  return value
    .split(',')
    .map((entry) => {
      const ip = entry.trim()
      const parts = ip.split(':')
      return ip.includes(':') && parts.length === 2 ? parts[0] : ip
    })
    .find(isIp)
}

/**
 * Client address as legacy records it on a session. Forwarding headers are client-controlled: this is metadata for the
 * sessions list only, never a security decision (the login rate limiter uses one global bucket for that reason).
 */
export function getClientIp(headers: Headers, remoteAddress?: string): string | null {
  for (const name of IP_HEADERS) {
    const value = headers.get(name)
    if (value === null) continue
    const ip = name === 'x-forwarded-for' ? fromForwardedFor(value) : value
    if (isIp(ip)) return ip
  }
  return isIp(remoteAddress) ? remoteAddress : null
}
