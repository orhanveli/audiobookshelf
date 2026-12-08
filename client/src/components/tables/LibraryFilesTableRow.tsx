import type { LibraryFile } from '@/api/types/item-page'
import type { AudioFile } from '@/api/types/library-item'
import { bytesPretty } from '@/lib/format'
import { useStrings } from '@/lib/i18n'
import { isAdminOrUp, userCan } from '@/lib/permissions'
import { useSession } from '@/stores/session'
import { ContextMenuDropdown, type ContextMenuItem } from '../ui/ContextMenuDropdown'
import { confirmDeleteLibraryFile, downloadLibraryFile } from './library-file-actions'

export type LibraryFileWithAudioFile = LibraryFile & { audioFile?: AudioFile }

export interface LibraryFilesTableRowProps {
  libraryItemId: string
  showFullPath: boolean
  file: LibraryFileWithAudioFile
  inModal?: boolean
  /** Legacy `@showMore`. */
  onShowMore: (audioFile: AudioFile) => void
}

/** Legacy `tables/LibraryFilesTableRow.vue`. */
export function LibraryFilesTableRow({ libraryItemId, showFullPath, file, inModal, onShowMore }: LibraryFilesTableRowProps) {
  const strings = useStrings()
  const user = useSession((s) => s.user)

  const contextMenuItems: ContextMenuItem[] = []
  if (userCan(user, 'download')) contextMenuItems.push({ text: strings.LabelDownload, action: 'download' })
  if (userCan(user, 'delete')) contextMenuItems.push({ text: strings.ButtonDelete, action: 'delete' })
  // Currently not showing this option in the Files tab modal
  if (isAdminOrUp(user) && file.audioFile && !inModal) contextMenuItems.push({ text: strings.LabelMoreInfo, action: 'more' })

  const contextMenuAction = ({ action }: { action: string }) => {
    if (action === 'delete') confirmDeleteLibraryFile(libraryItemId, file.ino)
    else if (action === 'download') downloadLibraryFile(libraryItemId, file.ino, file.metadata.filename)
    else if (action === 'more' && file.audioFile) onShowMore(file.audioFile)
  }

  return (
    <tr>
      <td className="px-4">{showFullPath ? file.metadata.path : file.metadata.relPath}</td>
      <td>{bytesPretty(file.metadata.size)}</td>
      <td className="text-xs">
        <div className="flex items-center">
          <p>{file.fileType}</p>
        </div>
      </td>
      {contextMenuItems.length > 0 && (
        <td className="text-center">
          <ContextMenuDropdown items={contextMenuItems} menuWidth={110} onAction={contextMenuAction} />
        </td>
      )}
    </tr>
  )
}
