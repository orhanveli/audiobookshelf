/** Legacy `utils/index.js` `ValidationError`: a bad query parameter, answered `{ error: message }` with `status`. */
export class ValidationError extends Error {
  readonly status = 400
  constructor(
    readonly paramName: string,
    message: string
  ) {
    super(`Query parameter "${paramName}" ${message}`)
  }
}

/** Legacy `utils/index.js` `NotFoundError`. */
export class NotFoundError extends Error {
  readonly status = 404
}

/**
 * Legacy `getQueryParamAsString` on Express' `req.query` (pass `qsQuery(c)`): the default when missing, else the value as a
 * string. Throws `ValidationError` when it is required and missing, an array, or a string over `maxLength`; the caller's
 * try/catch answers it, as legacy's does.
 */
export function getQueryParamAsString(query: Record<string, unknown>, paramName: string, defaultValue: string, required?: boolean, maxLength?: number): string
export function getQueryParamAsString(query: Record<string, unknown>, paramName: string, defaultValue: undefined): string | undefined
export function getQueryParamAsString(query: Record<string, unknown>, paramName: string, defaultValue: string | undefined = '', required = false, maxLength = 1000): string | undefined {
  const value = query[paramName]
  if (value === undefined || value === null) {
    if (required) throw new ValidationError(paramName, 'is required')
    return defaultValue
  }
  // Explicitly reject arrays to prevent type confusion
  if (Array.isArray(value)) throw new ValidationError(paramName, 'is an array')
  // Reject excessively long strings to prevent ReDoS attacks
  if (typeof value === 'string' && value.length > maxLength) throw new ValidationError(paramName, 'is too long')
  return String(value)
}
