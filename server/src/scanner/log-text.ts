// Keeps what a scanned file holds from flooding the log: the daily log keeps every line in memory.
import type { XmlNode } from '../lib/podcast-feed'

export const MAX_LOGGED_TEXT = 10_000
/** Objects and arrays inside each other: an XML element is two levels. */
const MAX_DEPTH = 100
const MAX_PRINTED = 1_000_000

/**
 * `JSON.stringify(json, null, 2)`, cut at `MAX_LOGGED_TEXT`. The document is measured first, without recursion: the indentation makes the
 * text of a small nested file grow with the square of its depth, and past some depth printing overflows the stack.
 */
export function printDocument(json: XmlNode): string {
  const open: Array<[value: unknown, depth: number]> = [[json, 0]]
  let length = 0
  while (open.length) {
    const [value, depth] = open.pop()!
    if (depth > MAX_DEPTH) return '(nested too deeply to print)'
    length += 2 * depth + (typeof value === 'string' ? value.length : 1)
    if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        length += key.length
        open.push([child, depth + 1])
      }
    }
    if (length > MAX_PRINTED) return '(too large to print)'
  }
  return JSON.stringify(json, null, 2).slice(0, MAX_LOGGED_TEXT)
}
