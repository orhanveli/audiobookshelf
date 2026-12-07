// Name characters: a root continues into a longer name when one of these sits right next to it.
const NAME = String.raw`\p{L}\p{N}_.~\-`

const encoders: ((s: string) => string)[] = [
  (s) => s, // as is
  (s) => s.replace(/\//g, '\\/'), // JSON-escaped slashes (`\/`), as some serializers write them
  encodeURI, // URL path: slashes stay, spaces and non-ASCII become %XX
  encodeURIComponent // inside a query value: `%2Fx%2Fconfig`
]

/** Each root and its replacement in every written form (raw, `\/`-escaped, URL-encoded), keyed by the text to find. First form wins on a collision. */
export function expandRoots(replacements: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [from, to] of Object.entries(replacements)) {
    for (const enc of encoders) out[enc(from)] ??= enc(to)
  }
  return out
}

/**
 * Replace each root prefix with its replacement, in one pass, only where the root is a whole path: not glued to a name on
 * either side (`[\p{L}\p{N}_.~-]`, Unicode-aware, and no `/` before it). So `/x/config` matches `/x/config`,
 * `/x/config/a`, `"/x/config"` and `(/x/config)` but not `/x/config2`, `/x/config-old`, `/x/configé`, `/x/config.bak` or
 * `/y/x/config`. The JSON-escaped (`\/x\/config`) and URL-encoded (`/x/caf%C3%A9`, `%2Fx%2Fconfig`) spellings of each root
 * are replaced too, with the replacement written the same way. Longest root first, so a root that prefixes another can't
 * clip it, and replacements are never rescanned, so a new path containing another old root is safe.
 * shortcut: a root followed by a sentence-ending '.' is left alone (indistinguishable from `.bak`); the diff shows it.
 */
export function replacePathRoots(text: string, replacements: Record<string, string>): string {
  const map = expandRoots(replacements)
  const keys = Object.keys(map).sort((a, b) => b.length - a.length)
  if (!keys.length) return text
  const re = new RegExp(`(?<![${NAME}/])(${keys.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![${NAME}])`, 'gu')
  return text.replace(re, (m) => map[m]!)
}
