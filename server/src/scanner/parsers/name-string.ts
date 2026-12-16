// Legacy utils/parsers/parseNameString.js. Takes a string and parses out first and last names:
//   comma separated lists ("Jon Smith, Jane Smith" or "Smith, Jon, Smith, Jane"),
//   "&", " and " or ";" separated ("Jon Smith & Jane Smith" or "Smith, Jon & Smith, Jane").
import { parseFullName } from '../../lib/parse-full-name'

export { nameToLastFirst } from '../../lib/parse-full-name'

interface NameParts {
  first_name: string | undefined
  last_name: string | undefined
}

function parseName(name: string): NameParts {
  const parts = parseFullName(name)
  let firstName = parts.first
  if (firstName && parts.middle) firstName += ' ' + parts.middle
  return { first_name: firstName, last_name: parts.last }
}

/** True when the segment is "Last, First" rather than "First Last". */
function checkIsALastName(name: string): boolean {
  if (!name.includes(' ')) return true // No spaces must be a Last name
  // Had spaces but not a first name i.e. "von Mises", must be last name only
  return !parseFullName(name).first
}

/** Trim names, drop blanks, and drop exact repeats. The first spelling is kept. */
// shortcut: services/items/update.ts has a private copy from Plan 2; Task C makes it import this one.
export function dedupeNames(names: unknown): string[] {
  if (!Array.isArray(names)) return []
  const seen = new Set<string>()
  const deduped: string[] = []
  for (const name of names) {
    if (typeof name !== 'string') continue
    const trimmed = name.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    deduped.push(trimmed)
  }
  return deduped
}

/** Legacy `parseNameString.parse`: the names in "First Last" form, or null for an empty string. */
export function parse(nameString: string | null | undefined): { names: string[] } | null {
  if (!nameString) return null

  let splitNames: string[] = []
  const isCommaSeparated = nameString.includes(',')

  // Example &LF: Friedman, Milton & Friedman, Rose
  if (nameString.includes('&')) {
    nameString.split('&').forEach((asa) => (splitNames = splitNames.concat(asa.split(','))))
  } else if (nameString.includes(' and ')) {
    nameString.split(' and ').forEach((asa) => (splitNames = splitNames.concat(asa.split(','))))
  } else if (nameString.includes(';')) {
    nameString.split(';').forEach((asa) => (splitNames = splitNames.concat(asa.split(','))))
  } else {
    splitNames = nameString.split(',')
  }
  if (splitNames.length) splitNames = splitNames.map((a) => a.trim())

  // If names are in Chinese, Japanese and Korean languages, return as is.
  if (/[\u4e00-\u9fff\u3040-\u30ff\u31f0-\u31ff]/.test(splitNames[0]!)) {
    return { names: dedupeNames(splitNames) }
  }

  let names: NameParts[] = []

  if (splitNames.length === 1) {
    // 1 name FIRST LAST
    names.push(parseName(nameString))
  } else {
    // Last, first or first last (only if using comma separator). Example: "Smith; James Jones" -> ["Smith", "James Jones"]
    const firstChunkIsALastName = !isCommaSeparated ? false : checkIsALastName(splitNames[0]!)
    const isEvenNum = splitNames.length % 2 === 0

    if (!isEvenNum && firstChunkIsALastName) {
      splitNames = splitNames.slice(0, splitNames.length - 1)
    }

    if (firstChunkIsALastName) {
      const num = splitNames.length / 2
      for (let i = 0; i < num; i++) {
        const last = splitNames.shift()
        const first = splitNames.shift()
        names.push({ first_name: first, last_name: last })
      }
    } else {
      splitNames.forEach((segment) => names.push(parseName(segment)))
    }
  }

  // Filter out names that have no first and last
  names = names.filter((n) => n.first_name || n.last_name)

  // Set name strings and remove duplicates
  return { names: dedupeNames(names.map((a) => (a.first_name ? `${a.first_name} ${a.last_name}` : a.last_name))) }
}
