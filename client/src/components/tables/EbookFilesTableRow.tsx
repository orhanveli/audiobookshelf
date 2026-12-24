import { useState } from 'react'
import type { LibraryFile } from '@/api/types/item-page'
import { bytesPretty } from '@/lib/format'
import { api } from '@/lib/http'
import { useStrings } from '@/lib/i18n'
import { userCan } from '@/lib/permissions'
import { toast } from '@/lib/toast'
import { useSession } from '@/stores/session'
import { ContextMenuDropdown, type ContextMenuItem } from '../ui/ContextMenuDropdown'
import { IconBtn } from '../ui/IconBtn'
import { Tooltip } from '../ui/Tooltip'
import { confirmDeleteLibraryFile, downloadLibraryFile } from './library-file-actions'

export interface EbookFilesTableRowProps {
  libraryItemId: string
  showFullPath: boolean
  file: LibraryFile
  libraryIsAudiobooksOnly: boolean
  /** Legacy `@read` with the file's ino. */
  onRead: (fileIno: string) => void
}

/** Legacy `tables/EbookFilesTableRow.vue`. */
export function EbookFilesTableRow({ libraryItemId, showFullPath, file, libraryIsAudiobooksOnly, onRead }: EbookFilesTableRowProps) {
  const strings = useStrings()
  const user = useSession((s) => s.user)
  const [processing, setProcessing] = useState(false)
  const isPrimary = !file.isSupplementary

  const contextMenuItems: ContextMenuItem[] = []
  if (userCan(user, 'update') && !libraryIsAudiobooksOnly) contextMenuItems.push({ text: isPrimary ? strings.LabelSetEbookAsSupplementary : strings.LabelSetEbookAsPrimary, action: 'updateStatus' })
  if (userCan(user, 'download')) contextMenuItems.push({ text: strings.LabelDownload, action: 'download' })
  if (userCan(user, 'delete')) contextMenuItems.push({ text: strings.ButtonDelete, action: 'delete' })

  const updateEbookStatus = () => {
    setProcessing(true)
    api
      .patch(`/api/items/${libraryItemId}/ebook/${file.ino}/status`)
      .then(() => toast.success('Ebook updated'))
      .catch((error: unknown) => {
        console.error('Failed to update ebook', error)
        toast.error('Failed to update ebook')
      })
      .finally(() => setProcessing(false))
  }

  const contextMenuAction = ({ action }: { action: string }) => {
    if (action === 'delete') confirmDeleteLibraryFile(libraryItemId, file.ino, setProcessing)
    else if (action === 'download') downloadLibraryFile(libraryItemId, file.ino, file.metadata.filename)
    else if (action === 'updateStatus') updateEbookStatus()
  }

  return (
    <tr>
      <td className="px-4">
        {showFullPath ? file.metadata.path : file.metadata.relPath}{' '}
        <Tooltip html text={strings.LabelPrimaryEbook} className="inline-block">
          {isPrimary && <span className="material-symbols text-success align-text-bottom">check_circle</span>}
        </Tooltip>
      </td>
      <td>{bytesPretty(file.metadata.size)}</td>
      <td className="text-xs">
        <IconBtn icon="auto_stories" outlined borderless iconFontSize="1.125rem" size={8} onClick={() => onRead(file.ino)} />
      </td>
      {contextMenuItems.length > 0 && (
        <td className="text-center">
          <ContextMenuDropdown items={contextMenuItems} menuWidth={130} processing={processing} onAction={contextMenuAction} />
        </td>
      )}
    </tr>
  )
}
