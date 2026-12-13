import type { ItemEditTabProps } from '@/lib/item-edit'
import { LibraryFilesTable } from '../../../tables/LibraryFilesTable'

/** Legacy `modals/item/tabs/Files.vue` (its `tracks` and `showDownload` are unused by the template: not ported). */
export function Files({ libraryItem }: ItemEditTabProps) {
  return (
    <div className="w-full h-full overflow-y-auto overflow-x-hidden px-4 py-6">
      <LibraryFilesTable expanded libraryItem={libraryItem} inModal />
    </div>
  )
}
