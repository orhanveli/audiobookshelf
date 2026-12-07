/**
 * Replace each root prefix with its replacement, in one pass, only where the root ends a path component: the next
 * character must not continue a name (`[A-Za-z0-9_.~-]`), so `/x/config` matches `/x/config`, `/x/config/a`, `"/x/config"`
 * and `/x/config, ` but not `/x/config2`, `/x/config-old` or `/x/config.bak`. Longest root first, so a root that prefixes
 * another can't clip it, and replacements are never rescanned, so a new path containing another old root is safe.
 * shortcut: a root followed by a sentence-ending '.' is left alone (indistinguishable from `.bak`); the diff shows it.
 */
export function replacePathRoots(text: string, replacements: Record<string, string>): string {
  const roots = Object.keys(replacements).sort((a, b) => b.length - a.length)
  if (!roots.length) return text
  const re = new RegExp(`(${roots.map((r) => r.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\w.~-])`, 'g')
  return text.replace(re, (m) => replacements[m]!)
}
