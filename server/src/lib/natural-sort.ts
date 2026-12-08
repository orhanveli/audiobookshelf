// Legacy `createNewSortInstance({ comparer: new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare })`
// over `libs/fastSort`: the comparer is not null-aware (null compares as the text "null").
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

export const naturalCompare = (a: unknown, b: unknown): number => collator.compare(a as string, b as string)

export interface Sorter<T> {
  dir: 1 | -1
  by: (item: T) => unknown
}

/** fast-sort's `by([...])`: the next sorter breaks a tie (or two nulls); stable, the input is left alone. */
export function sortBySorters<T>(list: T[], sorters: Sorter<T>[]): T[] {
  return [...list].sort((a, b) => {
    for (const { dir, by } of sorters) {
      const va = by(a)
      const vb = by(b)
      const result = naturalCompare(va, vb) * dir
      if (result !== 0 && !(va == null && vb == null)) return result
    }
    return 0
  })
}

/** `naturalSort(list).asc(by)` */
export const naturalAsc = <T>(list: T[], by: (item: T) => unknown = (item) => item): T[] => sortBySorters(list, [{ dir: 1, by }])
