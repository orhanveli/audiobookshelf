/**
 * Legacy utils/parsers/parseSeriesString.js: a series string into a name and sequence.
 * `Name #1a` gives `{ name: 'Name', sequence: '1a' }`; null for anything but a non-empty string.
 */
export function parseSeriesString(seriesString: unknown): { name: string; sequence: string | null } | null {
  if (!seriesString || typeof seriesString !== 'string') return null

  let sequence: string | null = null
  let name = seriesString
  // Sequence: any characters after " #" other than whitespace and another #. "Name #1a" is valid, "Name #1#a" or "Name #1 a" is not.
  const matchResults = seriesString.match(/ #([^#\s]+)$/)
  if (matchResults && matchResults.length && matchResults.length > 1) {
    sequence = matchResults[1]!
    name = seriesString.replace(matchResults[0], '')
  }
  return { name, sequence }
}
