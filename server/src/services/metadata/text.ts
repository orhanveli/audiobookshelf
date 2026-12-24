/** Legacy `utils/index.js` string helpers the providers and finders use. */

export function levenshteinDistance(a: unknown, b: unknown, caseSensitive = false): number {
  let str1 = String(a)
  let str2 = String(b)
  if (!caseSensitive) {
    str1 = str1.toLowerCase()
    str2 = str2.toLowerCase()
  }
  const track: number[][] = Array.from({ length: str2.length + 1 }, () => Array<number>(str1.length + 1).fill(0))
  for (let i = 0; i <= str1.length; i += 1) track[0]![i] = i
  for (let j = 0; j <= str2.length; j += 1) track[j]![0] = j
  for (let j = 1; j <= str2.length; j += 1) {
    for (let i = 1; i <= str1.length; i += 1) {
      const indicator = str1[i - 1] === str2[j - 1] ? 0 : 1
      track[j]![i] = Math.min(track[j]![i - 1]! + 1, track[j - 1]![i]! + 1, track[j - 1]![i - 1]! + indicator)
    }
  }
  return track[str2.length]![str1.length]!
}

export function levenshteinSimilarity(str1: string, str2: string, caseSensitive = false): number {
  const distance = levenshteinDistance(str1, str2, caseSensitive)
  const maxLength = Math.max(str1.length, str2.length)
  if (maxLength === 0) return 1
  return 1 - distance / maxLength
}

export const escapeRegExp = (str: unknown): string => (typeof str === 'string' ? str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : '')

export const isValidASIN = (str: unknown): boolean => typeof str === 'string' && /^[A-Z0-9]{10}$/.test(str)

/** Legacy's global `isNaN`, which coerces its argument. */
export const looseIsNaN = (value: unknown): boolean => isNaN(value as number)
