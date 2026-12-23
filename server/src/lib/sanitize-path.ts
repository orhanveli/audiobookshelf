/** normalize-path (stripTrailing false) + archiver's `sanitizePath`: backslashes are separators, no drive prefix, no leading "/" or "../". */
export function sanitizePath(path: string): string {
  const normalized = path === '\\' || path === '/' ? '/' : path.length <= 1 ? path : path.split(/[/\\]+/).join('/')
  return normalized.replace(/^\w+:/, '').replace(/^(\.\.\/|\/)+/, '')
}
