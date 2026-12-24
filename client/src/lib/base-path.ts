/** Port of server/src/config.ts normalizeBasePath: trim, leading `/`, no trailing `/`; empty, whitespace and `/` → ''. */
export function normalizeBasePath(raw: string | null | undefined): string {
  if (!raw) return ''
  const trimmed = raw.trim()
  if (!trimmed || trimmed === '/') return ''
  const withLeadingSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`
  return withLeadingSlash.endsWith('/') ? withLeadingSlash.slice(0, -1) : withLeadingSlash
}
