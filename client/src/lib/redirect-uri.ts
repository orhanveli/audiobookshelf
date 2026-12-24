/**
 * What may go on the mobile redirect list: `scheme://host[/path]`, or the private-use form `com.example.app:/path` of RFC 8252
 * (upstream #5717). The same pattern as `REDIRECT_URI_PATTERN` in server/src/services/users-auth/auth-settings.ts, which decides.
 */
const REDIRECT_URI_PATTERN = /^(?!(?:javascript|vbscript|data|file|blob|about|filesystem|view-source|jar):|https?:\/(?!\/))\w[\w+.-]*:(?:\/\/[\w.-]+(?:\/[\w./-]*)?|\/[\w.-][\w./-]*)$/i

export const isValidRedirectURI = (uri: string): boolean => REDIRECT_URI_PATTERN.test(uri)
