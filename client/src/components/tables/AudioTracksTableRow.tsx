import type { AudioTrack } from '@/api/types/item-page'
import type { AudioFile } from '@/api/types/library-item'
import { bytesPretty, secondsToTimestamp } from '@/lib/format'
import { useStrings } from '@/lib/i18n'
import { isAdminOrUp, userCan } from '@/lib/permissions'
import { useSession } from '@/stores/session'
import { ContextMenuDropdown, type ContextMenuItem } from '../ui/ContextMenuDropdown'
import { confirmDeleteLibraryFile, downloadLibraryFile } from './library-file-actions'

export type TrackWithAudioFile = AudioTrack & { audioFile?: AudioFile }

export interface AudioTracksTableRowProps {
  libraryItemId: string
  showFullPath: boolean
  track: TrackWithAudioFile
  /** Legacy `@showMore`. */
  onShowMore: (audioFile: AudioFile) => void
}

/** Legacy `tables/AudioTracksTableRow.vue`. */
export function AudioTracksTableRow({ libraryItemId, showFullPath, track, onShowMore }: AudioTracksTableRowProps) {
  const strings = useStrings()
  const user = useSession((s) => s.user)
  const audioFile = track.audioFile

  const contextMenuItems: ContextMenuItem[] = []
  if (userCan(user, 'download')) contextMenuItems.push({ text: strings.LabelDownload, action: 'download' })
  if (userCan(user, 'delete')) contextMenuItems.push({ text: strings.ButtonDelete, action: 'delete' })
  if (isAdminOrUp(user)) contextMenuItems.push({ text: strings.LabelMoreInfo, action: 'more' })

  const contextMenuAction = ({ action }: { action: string }) => {
    if (!audioFile) return
    if (action === 'delete') confirmDeleteLibraryFile(libraryItemId, audioFile.ino)
    else if (action === 'download') downloadLibraryFile(libraryItemId, audioFile.ino, track.metadata.filename)
    else if (action === 'more') onShowMore(audioFile)
  }

  return (
    <tr>
      <td className="text-center">
        <p>{track.index}</p>
      </td>
      <td className="font-sans">{showFullPath ? track.metadata.path : track.metadata.filename}</td>
      {!showFullPath && <td className="hidden lg:table-cell">{audioFile?.codec || ''}</td>}
      {!showFullPath && <td className="hidden xl:table-cell">{bytesPretty(audioFile?.bitRate || 0, 0)}</td>}
      <td className="hidden md:table-cell">{bytesPretty(track.metadata.size)}</td>
      <td className="hidden sm:table-cell">{secondsToTimestamp(track.duration)}</td>
      {contextMenuItems.length > 0 && (
        <td className="text-center">
          <ContextMenuDropdown items={contextMenuItems} menuWidth={110} onAction={contextMenuAction} />
        </td>
      )}
    </tr>
  )
}
