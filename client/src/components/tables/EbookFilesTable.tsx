import { useState } from 'react'
import { useCurrentLibrary } from '@/api/libraries'
import type { ItemPageLibraryItem } from '@/api/types/item-page'
import type { LibraryItem } from '@/api/types/library-item'
import { cn } from '@/lib/cn'
import { useStrings } from '@/lib/i18n'
import { isAdminOrUp, userCan } from '@/lib/permissions'
import { useSession } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { Btn } from '../ui/Btn'
import { Tooltip } from '../ui/Tooltip'
import { EbookFilesTableRow } from './EbookFilesTableRow'
import { useShowFullPath } from './library-file-actions'

/** Legacy `tables/EbookFilesTable.vue`: the item's ebook files; each can be read without saving progress. */
export function EbookFilesTable({ libraryItem, className }: { libraryItem: LibraryItem; className?: string }) {
  const strings = useStrings()
  const user = useSession((s) => s.user)
  const userIsAdmin = isAdminOrUp(user)
  // Legacy `libraries/getLibraryIsAudiobooksOnly`
  const libraryIsAudiobooksOnly = !!useCurrentLibrary()?.settings?.audiobooksOnly
  const [showFiles, setShowFiles] = useState(false)
  const [showFullPath, toggleFullPath] = useShowFullPath()

  const showMoreColumn = userCan(user, 'delete') || userCan(user, 'download') || (userCan(user, 'update') && !libraryIsAudiobooksOnly)
  const ebookFiles = ((libraryItem as ItemPageLibraryItem).libraryFiles || []).filter((lf) => lf.fileType === 'ebook')

  const readEbook = (fileIno: string) => useUiStore.getState().openReader({ libraryItem, keepProgress: false, fileId: fileIno })

  return (
    <div className={cn('w-full my-2', className)}>
      <div
        className="w-full bg-primary px-4 md:px-6 py-2 flex items-center cursor-pointer"
        onClick={(e) => {
          e.stopPropagation()
          setShowFiles(!showFiles)
        }}
      >
        <p className="pr-2 md:pr-4">{strings.HeaderEbookFiles}</p>
        <div className="h-5 md:h-7 w-5 md:w-7 rounded-full bg-white/10 flex items-center justify-center">
          <span className="text-sm font-mono">{ebookFiles.length}</span>
        </div>
        <div className="grow" />
        {userIsAdmin && (
          <Btn
            small
            color={showFullPath ? 'bg-gray-600' : 'bg-primary'}
            className="mr-2 hidden md:block"
            onClick={(e) => {
              e.stopPropagation()
              toggleFullPath()
            }}
          >
            {strings.ButtonFullPath}
          </Btn>
        )}
        <div className={cn('cursor-pointer h-10 w-10 rounded-full hover:bg-black-400 flex justify-center items-center duration-500', showFiles && 'transform rotate-180')}>
          <span className="material-symbols text-4xl">&#xe313;</span>
        </div>
      </div>
      {showFiles && (
        <div className="w-full transition-slide" data-state="open">
          <table className="text-sm tracksTable">
            <tbody>
              <tr>
                <th className="text-left px-4">{strings.LabelPath}</th>
                <th className="text-left w-24 min-w-24">{strings.LabelSize}</th>
                <th className="text-left px-4 w-24">
                  {strings.LabelRead}{' '}
                  <Tooltip html text={strings.LabelReadEbookWithoutProgress} direction="top" className="inline-block">
                    <span className="material-symbols text-sm align-middle">info</span>
                  </Tooltip>
                </th>
                {showMoreColumn && <th className="text-center w-16"></th>}
              </tr>
              {ebookFiles.map((file) => (
                <EbookFilesTableRow key={file.metadata.path} libraryItemId={libraryItem.id} showFullPath={showFullPath} file={file} libraryIsAudiobooksOnly={libraryIsAudiobooksOnly} onRead={readEbook} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
