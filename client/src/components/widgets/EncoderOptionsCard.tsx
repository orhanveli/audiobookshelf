import { useImperativeHandle, useState, type Ref } from 'react'
import { cn } from '@/lib/cn'
import { useStrings } from '@/lib/i18n'
import { TextInputWithLabel } from '../ui/TextInputWithLabel'
import { ToggleBtns } from '../ui/ToggleBtns'

export interface EncodingOptions {
  codec: string
  bitrate: string
  channels: number | string
}

export interface EncoderOptionsCardHandle {
  getEncodingOptions: () => EncodingOptions
}

interface EncoderTrack {
  codec?: string | null
  bitRate?: number | null
  channels?: number | null
  channelLayout?: string | null
}

const codecItems = [
  { text: 'Copy', value: 'copy' },
  { text: 'AAC', value: 'aac' },
  { text: 'OPUS', value: 'opus' }
]
const bitrateItems = ['32k', '64k', '128k', '192k'].map((value) => ({ text: value, value }))
const channelsItems = [
  { text: '1 (mono)', value: 1 },
  { text: '2 (stereo)', value: 2 }
]

/** Legacy `setCurrentValues`: the first track's channels/layout/codec, the highest channel count, the mean bitrate in KB/s. */
function currentValues(tracks: EncoderTrack[]): { codec: string; bitrate: number | ''; channels: number | ''; layout: string; mixed: boolean } {
  if (!tracks.length) return { codec: '', bitrate: '', channels: '', layout: '', mixed: false }
  let channels = tracks[0].channels ?? 0
  let total = 0
  let mixed = false
  for (const track of tracks) {
    total += typeof track.bitRate === 'number' && !isNaN(track.bitRate) ? track.bitRate : 0
    if ((track.channels ?? 0) > channels) channels = track.channels ?? 0
    if (track.codec !== tracks[0].codec) mixed = true
  }
  return { codec: tracks[0].codec ?? '', bitrate: Math.round(total / tracks.length / 1000), channels, layout: tracks[0].channelLayout ?? '', mixed }
}

/** Legacy `setPreset`. */
function preset(current: ReturnType<typeof currentValues>) {
  const codec = current.codec === 'aac' && !current.mixed ? 'copy' : 'aac'
  const bitrate = !current.bitrate ? '128k' : `${[32, 64, 128, 192].find((b) => b >= Number(current.bitrate)) || 192}k`
  const channels = !current.channels || isNaN(current.channels) ? 2 : Math.max(Math.min(Number(current.channels), 2), 1)
  return { codec, bitrate, channels }
}

/** Legacy `widgets/EncoderOptionsCard.vue`; the manage page reads the options through `ref.getEncodingOptions()`. */
export function EncoderOptionsCard({ audioTracks, disabled, ref }: { audioTracks: EncoderTrack[]; disabled?: boolean; ref?: Ref<EncoderOptionsCardHandle> }) {
  const strings = useStrings()
  const [current] = useState(() => currentValues(audioTracks))
  const [initial] = useState(() => preset(current))
  const [showAdvancedView, setShowAdvancedView] = useState(false)
  const [selectedCodec, setSelectedCodec] = useState(initial.codec)
  const [selectedBitrate, setSelectedBitrate] = useState(initial.bitrate)
  const [selectedChannels, setSelectedChannels] = useState<number>(initial.channels)
  const [customCodec, setCustomCodec] = useState<string>(() => localStorage.getItem('embedMetadataCodec') || 'aac')
  const [customBitrate, setCustomBitrate] = useState<string>(() => localStorage.getItem('embedMetadataBitrate') || '128k')
  const [customChannels, setCustomChannels] = useState<string | number>(() => localStorage.getItem('embedMetadataChannels') || 2)

  useImperativeHandle(ref, () => ({
    getEncodingOptions: () => (showAdvancedView ? { codec: customCodec || selectedCodec || 'aac', bitrate: customBitrate || selectedBitrate || '128k', channels: customChannels || selectedChannels || 2 } : { codec: selectedCodec || 'aac', bitrate: selectedBitrate || '128k', channels: selectedChannels || 2 })
  }))

  const tabClass = (active: boolean) => (active ? 'text-white bg-bg hover:bg-bg/60 border-b-bg' : 'text-gray-400 hover:text-gray-300 bg-primary/70 hover:bg-primary/60')
  const saved = (key: string, set: (v: string) => void) => (v: string) => {
    set(v)
    localStorage.setItem(key, v)
  }

  return (
    <div className="w-full py-2">
      <div className="flex -mb-px">
        <button type="button" disabled={disabled} className={cn('w-1/2 h-8 rounded-tl-md relative border border-black-200 flex items-center justify-center disabled:cursor-not-allowed', tabClass(!showAdvancedView))} onClick={() => setShowAdvancedView(false)}>
          <p className="text-sm">{strings.HeaderPresets}</p>
        </button>
        <button type="button" disabled={disabled} className={cn('w-1/2 h-8 rounded-tr-md relative border border-black-200 flex items-center justify-center -ml-px disabled:cursor-not-allowed', tabClass(showAdvancedView))} onClick={() => setShowAdvancedView(true)}>
          <p className="text-sm">{strings.HeaderAdvanced}</p>
        </button>
      </div>
      <div className="p-4 md:p-8 border border-black-200 rounded-b-md mr-px bg-bg">
        {!showAdvancedView ? (
          <div className="flex flex-wrap gap-4 sm:gap-8 justify-start sm:justify-center">
            <div className="flex flex-col items-start gap-2">
              <p className="text-sm w-40">{strings.LabelCodec}</p>
              <ToggleBtns value={selectedCodec} onChange={setSelectedCodec} items={codecItems} disabled={disabled} />
              <p className="text-xs text-gray-300">
                {strings.LabelCurrently} <span className="text-white">{current.codec}</span> {current.mixed && <span className="text-warning">(mixed)</span>}
              </p>
            </div>
            <div className="flex flex-col items-start gap-2">
              <p className="text-sm w-40">{strings.LabelBitrate}</p>
              <ToggleBtns value={selectedBitrate} onChange={setSelectedBitrate} items={bitrateItems} disabled={disabled} />
              <p className="text-xs text-gray-300">
                {strings.LabelCurrently} <span className="text-white">{current.bitrate} KB/s</span>
              </p>
            </div>
            <div className="flex flex-col items-start gap-2">
              <p className="text-sm w-40">{strings.LabelChannels}</p>
              <ToggleBtns value={selectedChannels} onChange={setSelectedChannels} items={channelsItems} disabled={disabled} />
              <p className="text-xs text-gray-300">
                {strings.LabelCurrently}{' '}
                <span className="text-white">
                  {current.channels} ({current.layout})
                </span>
              </p>
            </div>
          </div>
        ) : (
          <div>
            <div className="flex flex-wrap gap-4 sm:gap-8 justify-start sm:justify-center mb-4">
              <div className="w-40">
                <TextInputWithLabel value={customCodec} onChange={saved('embedMetadataCodec', setCustomCodec)} label={strings.LabelAudioCodec} disabled={disabled} />
              </div>
              <div className="w-40">
                <TextInputWithLabel value={customBitrate} onChange={saved('embedMetadataBitrate', setCustomBitrate)} label={strings.LabelAudioBitrate} disabled={disabled} />
              </div>
              <div className="w-40">
                <TextInputWithLabel value={customChannels} onChange={saved('embedMetadataChannels', setCustomChannels)} label={strings.LabelAudioChannels} type="number" disabled={disabled} />
              </div>
            </div>
            <p className="text-xs sm:text-sm text-warning sm:text-center">{strings.LabelEncodingWarningAdvancedSettings}</p>
          </div>
        )}
      </div>
    </div>
  )
}
