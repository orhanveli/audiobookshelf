import { logger } from './logger'

/** Legacy `utils/index.js` `validateUrl`: the normalized URL, or null (logged when the string does not parse). */
export function validateUrl(rawUrl: unknown): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null
  try {
    return new URL(rawUrl).toString()
  } catch (error) {
    logger.error(`Invalid URL "${rawUrl}"`, error)
    return null
  }
}
