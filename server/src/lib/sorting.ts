// Legacy `utils/index.js` getTitleIgnorePrefix / getTitlePrefixAtEnd. Legacy reads `global.ServerSettings.sortingPrefixes`;
// here the prefixes are an argument, and serializers get them from `sortingPrefixes()` (registered by `LibraryItemService`).

/** Legacy `getTitleParts`: [title without the prefix, capitalised prefix | null]. Prefixes are compared case-insensitively and are expected lowercase. */
function getTitleParts(title: string | null | undefined, prefixes: string[]): [string, string | null] {
  if (!title) return ['', null]
  for (const prefix of prefixes) {
    // e.g. for prefix "the". If title is "The Book" return ["Book", "The"]
    if (title.toLowerCase().startsWith(`${prefix} `)) return [title.slice(prefix.length + 1), `${prefix.slice(0, 1).toUpperCase()}${prefix.slice(1)}`]
  }
  return [title, null]
}

/** Remove sortingPrefixes from title: "The Good Book" => "Good Book". */
export function getTitleIgnorePrefix(title: string | null | undefined, prefixes: string[]): string {
  return getTitleParts(title, prefixes)[0]
}

/** Put the sorting prefix at the end of the title: "The Good Book" => "Good Book, The". */
export function getTitlePrefixAtEnd(title: string | null | undefined, prefixes: string[]): string | null | undefined {
  const [sort, prefix] = getTitleParts(title, prefixes)
  return prefix ? `${sort}, ${prefix}` : title
}

/** A series sequence, or null when it is blank (legacy stores `''`, which sorts as 0, upstream #5008). In SQL: `sequenceNumber` in `services/queries/library-item-filters.ts`. */
export const sequenceOrNull = (sequence: string | null | undefined): string | null => (sequence?.trim() ? sequence : null)

let prefixSource: (() => string[]) | undefined

/** Where serializers read `serverSettings.sortingPrefixes` from (set once at startup, like `logger.useLevel`). */
export function useSortingPrefixes(source: () => string[]): void {
  prefixSource = source
}

export function sortingPrefixes(): string[] {
  if (!prefixSource) throw new Error('sorting prefixes are not registered: call useSortingPrefixes at startup (composition.ts)')
  return prefixSource()
}
