import type { ReactNode } from 'react'
import { useCurrentLibrary } from '@/api/libraries'
import type { LibraryStats } from '@/api/types/bookshelf'
import { bytesPretty } from '@/lib/format'
import { formatNumber, useStrings } from '@/lib/i18n'

function Stat({ icon, iconClass = 'py-1', value, label }: { icon: string; iconClass?: string; value: string; label: ReactNode }) {
  return (
    <div className="flex p-2">
      <span className={`material-symbols text-5xl ${iconClass}`}>{icon}</span>
      <div className="px-1">
        <p className="text-4.5xl leading-none font-bold">{value}</p>
        <p className="text-xs md:text-sm text-white/80">{label}</p>
      </div>
    </div>
  )
}

/** Legacy `components/stats/PreviewIcons.vue`: the library stats headline numbers. */
export function PreviewIcons({ libraryStats }: { libraryStats: Partial<LibraryStats> | null | undefined }) {
  const strings = useStrings()
  const isBookLibrary = useCurrentLibrary()?.mediaType === 'book'
  const totalHours = Math.round((libraryStats?.totalDuration || 0) / (60 * 60))
  const useOverallHours = totalHours < 10000
  const totalTime = useOverallHours ? totalHours : Math.round(totalHours / 24)
  const [totalSizeNum, totalSizeMod] = bytesPretty(libraryStats?.totalSize || 0, 1).split(' ')

  return (
    <div className="flex flex-wrap justify-center mt-6">
      <Stat icon="newsstand" value={formatNumber(libraryStats?.totalItems || 0)} label={strings.LabelStatsItemsInLibrary} />
      <Stat icon="show_chart" value={formatNumber(totalTime)} label={useOverallHours ? strings.LabelStatsOverallHours : strings.LabelStatsOverallDays} />
      {isBookLibrary && <Stat icon="person" value={formatNumber(libraryStats?.totalAuthors || 0)} label={strings.LabelStatsAuthors} />}
      <Stat icon="insert_drive_file" iconClass="pt-1" value={formatNumber(Number(totalSizeNum))} label={`${strings.LabelSize} (${totalSizeMod})`} />
      <Stat icon="audio_file" iconClass="pt-1" value={formatNumber(libraryStats?.numAudioTracks || 0)} label={strings.LabelStatsAudioTracks} />
    </div>
  )
}
