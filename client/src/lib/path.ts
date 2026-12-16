/** Node `path.posix.extname` (legacy used Node's `path` and its browser polyfill). */
export function extname(path: string): string {
  const trimmed = path.replace(/\/+$/, '')
  const name = trimmed.slice(trimmed.lastIndexOf('/') + 1)
  let startDot = -1
  let end = -1
  let preDotState = 0
  for (let i = name.length - 1; i >= 0; i--) {
    if (end === -1) end = i + 1
    if (name[i] === '.') {
      if (startDot === -1) startDot = i
      else if (preDotState !== 1) preDotState = 1
    } else if (startDot !== -1) {
      preDotState = -1
    }
  }
  if (startDot === -1 || end === -1 || preDotState === 0 || (preDotState === 1 && startDot === end - 1 && startDot === 1)) return ''
  return name.slice(startDot, end)
}
