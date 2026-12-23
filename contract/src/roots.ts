// Name characters: a root continues into a longer name when one of these sits right next to it.
const NAME = String.raw`\p{L}\p{N}_.~\-`

const lowerHex = (s: string) => s.replace(/%[0-9A-F]{2}/g, (h) => h.toLowerCase())
const segments = (s: string) => s.split('/').map(encodeURIComponent).join('/')

const encoders: ((s: string) => string)[] = [
  (s) => s, // as is
  (s) => JSON.stringify(s).slice(1, -1).replace(/\//g, '\\/'), // JSON-escaped slashes (`\/`), as some serializers write them
  encodeURI, // URL path: slashes stay, spaces and non-ASCII become %XX
  encodeURIComponent, // inside a query value: `%2Fx%2Fconfig`
  segments, // path built per segment: slashes stay, `& + , : ; = @ $` are escaped too (`/x/my%26dir`)
  (s) => lowerHex(encodeURI(s)), // lowercase hex (`%c3%a9`), as some clients write it
  (s) => lowerHex(encodeURIComponent(s)),
  (s) => lowerHex(segments(s))
]

// Hex of the ASCII name characters `- . _ ~`, digits and letters: `%2D` and `\u002d` continue a name like the character itself.
const ASCII_NAME_HEX = '2[DdEe]|5[Ff]|7[Ee]|3[0-9]|[46][1-9A-Fa-f]|[57][0-9Aa]'
// A name also continues in escaped form: any percent-encoded byte >= 0x80 (start of a non-ASCII UTF-8 character), a percent-encoded
// ASCII name character, or a JSON `\uXXXX` escape of a non-ASCII or ASCII name character.
const ESCAPED_NAME = String.raw`%(?:[89A-Fa-f][0-9A-Fa-f]|${ASCII_NAME_HEX})|\\u(?:00(?:${ASCII_NAME_HEX})|(?!00[0-7])[0-9A-Fa-f]{4})`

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
 * either side (`[\p{L}\p{N}_.~-]`, Unicode-aware, also when the continuation is escaped as `%XX` or `\uXXXX`; and no `/` before
 * it, except after `file://`). So `/x/config` matches `/x/config`,
 * `/x/config/a`, `"/x/config"` and `(/x/config)` but not `/x/config2`, `/x/config-old`, `/x/configé`, `/x/config.bak` or
 * `/y/x/config`; likewise `/x/config%C3%A9`, `/x/config%2Dold`, `\/x\/config\u00e9`. The JSON-escaped (`\/x\/config`) and URL-encoded
 * (`/x/caf%C3%A9`, `%2Fx%2Fconfig`, per-segment `/x/my%26dir`, lowercase hex `%c3%a9`) spellings of each root are replaced too,
 * with the replacement written the same way; `file:///x/config` works. Longest root first, so a root that prefixes another can't
 * clip it, and replacements are never rescanned, so a new path containing another old root is safe.
 * shortcut: a root followed by a sentence-ending '.' is left alone (indistinguishable from `.bak`); the diff shows it.
 */
export function replacePathRoots(text: string, replacements: Record<string, string>): string {
  const map = expandRoots(replacements)
  const keys = Object.keys(map).sort((a, b) => b.length - a.length)
  if (!keys.length) return text
  const re = new RegExp(`(?:(?<![${NAME}/])|(?<=file://))(${keys.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![${NAME}]|${ESCAPED_NAME})`, 'gu')
  return text.replace(re, (m) => map[m]!)
}
