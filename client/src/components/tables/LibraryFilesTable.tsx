import type { LibraryItem } from '@/api/types/library-item'

export interface LibraryFilesTableProps {
  libraryItem: LibraryItem
  /** Start expanded. */
  expanded?: boolean
  inModal?: boolean
}

/** Stub of legacy `components/tables/LibraryFilesTable.vue`; Task 5 overwrites it and keeps these props. */
export function LibraryFilesTable(_props: LibraryFilesTableProps) {
  return null
}
