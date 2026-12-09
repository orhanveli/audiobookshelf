import { Link } from '@tanstack/react-router'
import type { PodcastEpisodeDownload } from '@/api/types/misc'
import { dateDistanceFromNow } from '@/lib/format'
import { useStrings } from '@/lib/i18n'
import { ExplicitIndicator } from '../../widgets/ExplicitIndicator'
import { PodcastTypeIndicator } from '../../widgets/PodcastTypeIndicator'

/** Legacy `components/tables/podcast/DownloadQueueTable.vue` (its unused `libraryItemId` prop is not ported). */
export function DownloadQueueTable({ queue }: { queue: PodcastEpisodeDownload[] }) {
  const strings = useStrings()
  return (
    <div className="w-full my-2">
      <div className="w-full bg-primary px-4 md:px-6 py-2 flex items-center">
        <p className="pr-2 md:pr-4">{strings.HeaderDownloadQueue}</p>
        <div className="h-5 md:h-7 w-5 md:w-7 rounded-full bg-white/10 flex items-center justify-center">
          <span className="text-sm font-mono">{queue.length}</span>
        </div>
      </div>
      <div className="w-full">
        <table className="text-sm tracksTable">
          <tbody>
            <tr>
              <th className="text-left px-4 min-w-48">{strings.LabelPodcast}</th>
              <th className="text-left w-32 min-w-32">{strings.LabelEpisode}</th>
              <th className="text-left px-4">{strings.LabelEpisodeTitle}</th>
              <th className="text-left px-4 w-48">{strings.LabelPubDate}</th>
            </tr>
            {queue.map((downloadQueued) => (
              <tr key={downloadQueued.id}>
                <td className="px-4">
                  <div className="flex items-center">
                    <Link to="/item/$id" params={{ id: downloadQueued.libraryItemId }} className="text-sm text-gray-200 hover:underline">
                      {downloadQueued.podcastTitle}
                    </Link>
                    {downloadQueued.podcastExplicit && <ExplicitIndicator />}
                  </div>
                </td>
                <td>
                  <div className="flex items-center">
                    {downloadQueued.season && <div>{downloadQueued.season}x</div>}
                    {downloadQueued.episode && <div>{downloadQueued.episode}</div>}
                    <PodcastTypeIndicator type={downloadQueued.episodeType} />
                  </div>
                </td>
                <td dir="auto" className="px-4">
                  {downloadQueued.episodeDisplayTitle}
                </td>
                <td className="text-xs">
                  <div className="flex items-center">
                    <p>{dateDistanceFromNow(downloadQueued.publishedAt)}</p>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
