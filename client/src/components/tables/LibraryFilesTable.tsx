import { useState } from 'react'
import type { ItemPageLibraryItem } from '@/api/types/item-page'
import type { AudioFile, LibraryItem } from '@/api/types/library-item'
import { cn } from '@/lib/cn'
import { useStrings } from '@/lib/i18n'
import { isAdminOrUp, userCan } from '@/lib/permissions'
import { useSession } from '@/stores/session'
import { AudioFileDataModal } from '../modals/AudioFileDataModal'
import { Btn } from '../ui/Btn'
import { useShowFullPath } from './library-file-actions'
import { LibraryFilesTableRow, type LibraryFileWithAudioFile } from './LibraryFilesTableRow'

export interface LibraryFilesTableProps {
  libraryItem: LibraryItem
  /** Start expanded. */
  expanded?: boolean
  inModal?: boolean
  /** Legacy `class` at the call site; applied to the component's own root element. */
  className?: string
}

/** Legacy `components/tables/LibraryFilesTable.vue`: the item's files; admins get "more info" for audio files. */
export function LibraryFilesTable({ libraryItem, expanded, inModal, className }: LibraryFilesTableProps) {
  const strings = useStrings()
  const user = useSession((s) => s.user)
  const userIsAdmin = isAdminOrUp(user)
  const userCanDownload = userCan(user, 'download')
  const userCanDelete = userCan(user, 'delete')
  const [showFiles, setShowFiles] = useState(!!expanded)
  const [showFullPath, toggleFullPath] = useShowFullPath()
  const [showAudioFileDataModal, setShowAudioFileDataModal] = useState(false)
  const [selectedAudioFile, setSelectedAudioFile] = useState<AudioFile | null>(null)

  const libraryItemId = libraryItem.id
  const files = (libraryItem as ItemPageLibraryItem).libraryFiles || []
  const audioFiles = libraryItem.mediaType === 'podcast' ? (libraryItem.media.episodes || []).map((ep) => ep.audioFile).filter((af): af is AudioFile => !!af) : libraryItem.media.audioFiles || []
  const filesWithAudioFile: LibraryFileWithAudioFile[] = files.map((file) => (file.fileType === 'audio' ? { ...file, audioFile: audioFiles.find((af) => af.ino === file.ino) } : file))

  const showMore = (audioFile: AudioFile) => {
    setSelectedAudioFile(audioFile)
    setShowAudioFileDataModal(true)
  }

  return (
    // Legacy's Files tab passed `:is-missing` to a table with no such prop: Vue 2 put it on the root as an attribute, with no visible change.
    <div className={cn('w-full my-2', className)} is-missing={inModal && libraryItem.isMissing ? 'true' : undefined}>
      <div
        className="w-full bg-primary px-4 md:px-6 py-2 flex items-center cursor-pointer"
        onClick={(e) => {
          e.stopPropagation()
          setShowFiles(!showFiles)
        }}
      >
        <p className="pr-2 md:pr-4">{strings.HeaderLibraryFiles}</p>
        <div className="h-5 md:h-7 w-5 md:w-7 rounded-full bg-white/10 flex items-center justify-center">
          <span className="text-sm font-mono">{files.length}</span>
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
                <th className="text-left px-4 w-24">{strings.LabelType}</th>
                {(userCanDelete || userCanDownload || (userIsAdmin && audioFiles.length > 0 && !inModal)) && <th className="text-center w-16"></th>}
              </tr>
              {filesWithAudioFile.map((file) => (
                <LibraryFilesTableRow key={file.metadata.path} libraryItemId={libraryItemId} showFullPath={showFullPath} file={file} inModal={inModal} onShowMore={showMore} />
              ))}
            </tbody>
          </table>
        </div>
      )}

      <AudioFileDataModal open={showAudioFileDataModal} onOpenChange={setShowAudioFileDataModal} libraryItemId={libraryItemId} audioFile={selectedAudioFile} />
    </div>
  )
}
