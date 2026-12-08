import type { LibraryItem } from '@/api/types/library-item'

export interface ChaptersTableProps {
  libraryItem: LibraryItem
  keepOpen?: boolean
  /** Legacy `@close`. */
  onClose?: () => void
  /** Legacy `class` at the call site; applied to the component's own root element. */
  className?: string
}

/** Stub of legacy `components/tables/ChaptersTable.vue`; Task 5 overwrites it and keeps these props. */
export function ChaptersTable(_props: ChaptersTableProps) {
  return null
}
