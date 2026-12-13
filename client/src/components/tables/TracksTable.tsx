import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import type { AudioFile } from '@/api/types/library-item'
import { cn } from '@/lib/cn'
import { useStrings } from '@/lib/i18n'
import { isAdminOrUp, userCan } from '@/lib/permissions'
import { useSession } from '@/stores/session'
import { AudioFileDataModal } from '../modals/AudioFileDataModal'
import { Btn } from '../ui/Btn'
import { AudioTracksTableRow, type TrackWithAudioFile } from './AudioTracksTableRow'
import { useShowFullPath } from './library-file-actions'

export interface TracksTableProps {
  title?: string
  tracks: TrackWithAudioFile[]
  libraryItemId: string
  isFile?: boolean
  className?: string
}

/** Legacy `tables/TracksTable.vue`: the collapsible audio track list. */
export function TracksTable({ title = 'Audio Tracks', tracks, libraryItemId, isFile, className }: TracksTableProps) {
  const strings = useStrings()
  const user = useSession((s) => s.user)
  const userIsAdmin = isAdminOrUp(user)
  const [showTracks, setShowTracks] = useState(false)
  const [showFullPath, toggleFullPath] = useShowFullPath()
  const [selectedAudioFile, setSelectedAudioFile] = useState<AudioFile | null>(null)
  const [showAudioFileDataModal, setShowAudioFileDataModal] = useState(false)

  const showMore = (audioFile: AudioFile) => {
    setSelectedAudioFile(audioFile)
    setShowAudioFileDataModal(true)
  }

  return (
    <div className={cn('w-full my-2', className)}>
      <div
        className="w-full bg-primary px-4 md:px-6 py-2 flex items-center cursor-pointer"
        onClick={(e) => {
          e.stopPropagation()
          setShowTracks(!showTracks)
        }}
      >
        <p className="pr-2 md:pr-4">{title}</p>
        <div className="h-5 md:h-7 w-5 md:w-7 rounded-full bg-white/10 flex items-center justify-center">
          <span className="text-sm font-mono">{tracks.length}</span>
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
        {userCan(user, 'update') && !isFile && (
          <Link to="/audiobook/$id/edit" params={{ id: libraryItemId }} className="mr-2 md:mr-4" onMouseDown={(e) => e.preventDefault()} onClick={(e) => e.stopPropagation()}>
            <Btn small color="bg-primary">
              {strings.ButtonManageTracks}
            </Btn>
          </Link>
        )}
        <div className={cn('cursor-pointer h-10 w-10 rounded-full hover:bg-black-400 flex justify-center items-center duration-500', showTracks && 'transform rotate-180')}>
          <span className="material-symbols text-4xl">&#xe313;</span>
        </div>
      </div>
      {showTracks && (
        <div className="w-full transition-slide" data-state="open">
          <table className="text-sm tracksTable">
            <tbody>
              <tr>
                <th className="w-10">#</th>
                <th className="text-left">{strings.LabelFilename}</th>
                {!showFullPath && <th className="text-left w-20 hidden lg:table-cell">{strings.LabelCodec}</th>}
                {!showFullPath && <th className="text-left w-20 hidden xl:table-cell">{strings.LabelBitrate}</th>}
                <th className="text-left w-20 hidden md:table-cell">{strings.LabelSize}</th>
                <th className="text-left w-20 hidden sm:table-cell">{strings.LabelDuration}</th>
                <th className="text-center w-16"></th>
              </tr>
              {tracks.map((track) => (
                <AudioTracksTableRow key={track.index} track={track} libraryItemId={libraryItemId} showFullPath={showFullPath} onShowMore={showMore} />
              ))}
            </tbody>
          </table>
        </div>
      )}

      <AudioFileDataModal open={showAudioFileDataModal} onOpenChange={setShowAudioFileDataModal} libraryItemId={libraryItemId} audioFile={selectedAudioFile} />
    </div>
  )
}
