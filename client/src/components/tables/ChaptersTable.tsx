import type { LibraryItem } from '@/api/types/library-item'

export interface ChaptersTableProps {
  libraryItem: LibraryItem
  keepOpen?: boolean
  /** Legacy `@close`. */
  onClose?: () => void
}

/** Stub of legacy `components/tables/ChaptersTable.vue`; Task 5 overwrites it and keeps these props. */
export function ChaptersTable(_props: ChaptersTableProps) {
  return null
}
