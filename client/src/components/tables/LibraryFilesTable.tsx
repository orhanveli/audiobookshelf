import type { LibraryItem } from '@/api/types/library-item'

export interface LibraryFilesTableProps {
  libraryItem: LibraryItem
  /** Start expanded. */
  expanded?: boolean
  inModal?: boolean
  /** Legacy `class` at the call site; applied to the component's own root element. */
  className?: string
}

/** Stub of legacy `components/tables/LibraryFilesTable.vue`; Task 5 overwrites it and keeps these props. */
export function LibraryFilesTable(_props: LibraryFilesTableProps) {
  return null
}
