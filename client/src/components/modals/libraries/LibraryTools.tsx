import { api } from '@/lib/http'
import { getString, useStrings } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { useUiStore } from '@/stores/ui'
import { Btn } from '../../ui/Btn'
import type { LibraryCopy } from './types'

/** Legacy `LibraryTools.vue`: remove every `metadata.json` / `metadata.abs` file of the library. */
export function LibraryTools({ library, libraryId, onProcessingChange }: { library: LibraryCopy; libraryId: string; onProcessingChange: (processing: boolean) => void }) {
  const strings = useStrings()

  const removeAllMetadataInLibrary = async (ext: string) => {
    onProcessingChange(true)
    try {
      const data = await api.post<{ found: number; removed: number }>(`/api/libraries/${libraryId}/remove-metadata`, undefined, { query: { ext } })
      if (!data.found) toast.info(getString('ToastMetadataFilesRemovedNoneFound', [ext]))
      else if (!data.removed) toast.success(getString('ToastMetadataFilesRemovedNoneRemoved', [ext]))
      else toast.success(getString('ToastMetadataFilesRemovedSuccess', [data.removed, ext]))
    } catch (error) {
      console.error('Failed to remove metadata files', error)
      toast.error(getString('ToastMetadataFilesRemovedError', [ext]))
    }
    onProcessingChange(false)
  }

  const removeAllMetadataClick = (ext: string) => useUiStore.getState().showConfirm({ message: getString('MessageConfirmRemoveMetadataFiles', [ext]), persistent: true, type: 'yesNo', callback: (confirmed) => confirmed && void removeAllMetadataInLibrary(ext) })

  return (
    <div className="w-full h-full px-1 md:px-2 py-1 mb-4">
      <div className="w-full border border-black-200 p-4 my-8">
        <div className="flex flex-wrap items-center">
          <div>
            <p className="text-lg">{strings.LabelRemoveMetadataFile}</p>
            <p className="max-w-sm text-sm pt-2 text-gray-300">{getString('LabelRemoveMetadataFileHelp', [library.mediaType])}</p>
          </div>
          <div className="grow" />
          <div>
            <Btn className="mb-4 block" onClick={() => removeAllMetadataClick('json')}>
              {strings.LabelRemoveAllMetadataJson}
            </Btn>
            <Btn onClick={() => removeAllMetadataClick('abs')}>{strings.LabelRemoveAllMetadataAbs}</Btn>
          </div>
        </div>
      </div>
    </div>
  )
}
