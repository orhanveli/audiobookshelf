import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { AudioFile } from '@/api/types/library-item'
import { copyToClipboard } from '@/lib/clipboard'
import { bytesPretty, secondsToTimestamp } from '@/lib/format'
import { api } from '@/lib/http'
import { useStrings } from '@/lib/i18n'
import { isAdminOrUp } from '@/lib/permissions'
import { toast } from '@/lib/toast'
import { useSession } from '@/stores/session'
import { Btn } from '../ui/Btn'
import { TextareaWithLabel } from '../ui/TextareaWithLabel'
import { TextInputWithLabel } from '../ui/TextInputWithLabel'
import { Modal } from './Modal'

export interface AudioFileDataModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  libraryItemId: string
  audioFile: AudioFile | null
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex mb-1">
      <p className="w-32 text-black-50">{label}</p>
      <p>{children}</p>
    </div>
  )
}

/** Legacy `modals/AudioFileDataModal.vue`: an audio file's details and meta tags; admins can probe it with ffprobe. */
export function AudioFileDataModal({ open, onOpenChange, libraryItemId, audioFile }: AudioFileDataModalProps) {
  const strings = useStrings()
  const userIsAdminOrUp = useSession((s) => isAdminOrUp(s.user))
  const [probingFile, setProbingFile] = useState(false)
  const [ffprobeData, setFfprobeData] = useState<Record<string, unknown> | null>(null)
  const [hasCopied, setHasCopied] = useState(false)
  const copiedTimeout = useRef<ReturnType<typeof setTimeout>>(undefined)

  useEffect(() => {
    if (!open) return
    setFfprobeData(null)
    setProbingFile(false)
  }, [open])
  useEffect(() => () => clearTimeout(copiedTimeout.current), [])

  const metadata = audioFile?.metadata
  const metaTags = (audioFile?.metaTags as Record<string, string | null> | undefined) || {}
  const prettyFfprobeData = ffprobeData ? JSON.stringify(ffprobeData, null, 2) : ''

  const getFFProbeData = () => {
    if (!audioFile) return
    setProbingFile(true)
    api
      .get<Record<string, unknown>>(`/api/items/${libraryItemId}/ffprobe/${audioFile.ino}`)
      .then((data) => {
        console.log('Got ffprobe data', data)
        setFfprobeData(data)
      })
      .catch((error: unknown) => {
        console.error('Failed to get ffprobe data', error)
        toast.error(strings.ToastFailedToLoadData)
      })
      .finally(() => setProbingFile(false))
  }

  const copy = () => {
    clearTimeout(copiedTimeout.current)
    void copyToClipboard(prettyFfprobeData).then(() => {
      setHasCopied(true)
      copiedTimeout.current = setTimeout(() => setHasCopied(false), 2000)
    })
  }

  return (
    <Modal open={open} onOpenChange={onOpenChange} name="audiofile-data-modal" ariaLabel={metadata?.filename || strings.LabelMoreInfo} width={700} height="unset">
      {audioFile && metadata && (
        <div className="w-full rounded-lg bg-bg box-shadow-md overflow-y-auto overflow-x-hidden p-6" style={{ maxHeight: '80vh' }}>
          <div className="flex items-center justify-between">
            <p className="text-base text-gray-200 truncate">{metadata.filename}</p>
            {ffprobeData ? (
              <Btn small className="ml-2" onClick={() => setFfprobeData(null)}>
                {strings.ButtonReset}
              </Btn>
            ) : (
              userIsAdminOrUp && (
                <Btn small loading={probingFile} className="ml-2" onClick={getFFProbeData}>
                  {strings.ButtonProbeAudioFile}
                </Btn>
              )
            )}
          </div>

          <div className="w-full h-px bg-white/10 my-4" />

          {!ffprobeData ? (
            <>
              <TextInputWithLabel value={metadata.path} readonly label={strings.LabelPath} className="mb-4 text-sm" />

              <div className="flex flex-col sm:flex-row text-sm">
                <div className="w-full sm:w-1/2">
                  <Field label={strings.LabelSize}>{bytesPretty(metadata.size)}</Field>
                  <Field label={strings.LabelDuration}>{secondsToTimestamp(audioFile.duration)}</Field>
                  <Field label={strings.LabelFormat}>{audioFile.format}</Field>
                  <Field label={strings.LabelChapters}>{audioFile.chapters?.length || 0}</Field>
                  {!!audioFile.embeddedCoverArt && <Field label={strings.LabelEmbeddedCover}>{String(audioFile.embeddedCoverArt)}</Field>}
                </div>
                <div className="w-full sm:w-1/2">
                  <Field label={strings.LabelCodec}>{audioFile.codec}</Field>
                  <Field label={strings.LabelChannels}>
                    {audioFile.channels} ({audioFile.channelLayout})
                  </Field>
                  <Field label={strings.LabelBitrate}>{bytesPretty(audioFile.bitRate || 0, 0)}</Field>
                  <Field label={strings.LabelTimeBase}>{String(audioFile.timeBase ?? '')}</Field>
                  {!!audioFile.language && <Field label={strings.LabelLanguage}>{String(audioFile.language)}</Field>}
                </div>
              </div>

              <div className="w-full h-px bg-white/10 my-4" />

              <p className="font-bold mb-2">{strings.LabelMetaTags}</p>

              {Object.entries(metaTags).map(([key, value]) => (
                <div key={key} className="flex mb-1 text-sm">
                  <p className="w-32 min-w-32 text-black-50 mb-1">{key.replace('tag', '')}</p>
                  <p>{value}</p>
                </div>
              ))}
            </>
          ) : (
            <div className="w-full">
              <div className="relative">
                <TextareaWithLabel value={prettyFfprobeData} readonly rows={30} className="text-xs" />

                <button
                  className={`absolute top-4 right-4 ${hasCopied ? 'text-success' : 'text-gray-400 hover:text-white'}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    copy()
                  }}
                >
                  <span className="material-symbols">{hasCopied ? 'done' : 'content_copy'}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </Modal>
  )
}
