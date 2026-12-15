import { useCallback, useEffect, useState } from 'react'
import { closeFeed, loadFeeds } from '@/api/feeds'
import type { RssFeedFull } from '@/api/types/config-b'
import { SettingsContent } from '@/components/app/SettingsContent'
import { ViewFeedModal } from '@/components/modals/rssfeed/ViewFeedModal'
import { IconBtn } from '@/components/ui/IconBtn'
import { Tooltip } from '@/components/ui/Tooltip'
import { routerBasePath } from '@/config'
import { dateDistanceFromNow, formatDatetime } from '@/lib/format'
import { useStrings, type Strings } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { useSession } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import './rss-feeds.css'

function entityTypeLabel(strings: Strings, entityType: string): string {
  if (entityType === 'libraryItem') return strings.LabelItem
  if (entityType === 'series') return strings.LabelSeries
  if (entityType === 'collection') return strings.LabelCollection
  return strings.LabelUnknown
}

const coverUrl = (feed: RssFeedFull) => (feed.coverPath ? `${routerBasePath}${feed.feedUrl}/cover` : `${routerBasePath}/Logo.png`)

/** Legacy `pages/config/rss-feeds.vue`: every open feed; a row opens the view modal, the bin closes the feed. */
export function Page() {
  const strings = useStrings()
  const serverSettings = useSession((s) => s.serverSettings)
  const showConfirm = useUiStore((s) => s.showConfirm)
  const [feeds, setFeeds] = useState<RssFeedFull[]>([])
  const [selectedFeed, setSelectedFeed] = useState<RssFeedFull | null>(null)
  const [showFeedModal, setShowFeedModal] = useState(false)

  const reload = useCallback(async () => {
    try {
      setFeeds(await loadFeeds())
    } catch (error) {
      console.error('Failed to load RSS feeds', error)
      toast.error(strings.ToastFailedToLoadData)
    }
  }, [strings])

  useEffect(() => {
    void reload()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const deleteFeedClick = (feed: RssFeedFull) => {
    showConfirm({
      message: strings.MessageConfirmCloseFeed,
      type: 'yesNo',
      callback: async (confirmed) => {
        if (!confirmed) return
        try {
          await closeFeed(feed.id)
          toast.success(strings.ToastRSSFeedCloseSuccess)
          void reload()
        } catch (error) {
          console.error('Failed to close RSS feed', error)
          toast.error(strings.ToastRSSFeedCloseFailed)
        }
      }
    })
  }

  return (
    <div>
      <SettingsContent
        headerText={strings.HeaderRSSFeeds}
        headerItems={
          <Tooltip html text={strings.LabelClickForMoreInfo} className="inline-flex ml-2">
            <a href="https://audiobookshelf.org/docs/documentation/libraries/common-content/public-shares#rss-feed" target="_blank" rel="noreferrer" className="inline-flex" aria-label={strings.LabelClickForMoreInfo}>
              <span className="material-symbols text-xl w-5 text-gray-200">help_outline</span>
            </a>
          </Tooltip>
        }
      >
        {feeds.length > 0 && (
          <div className="block max-w-full pt-2">
            <table className="rssFeedsTable text-xs">
              <tbody>
                <tr className="bg-primary/40 h-12">
                  <th className="w-16 min-w-16"></th>
                  <th className="w-48 max-w-64 min-w-24 text-left truncate">{strings.LabelTitle}</th>
                  <th className="w-48 min-w-24 text-left hidden xl:table-cell">{strings.LabelSlug}</th>
                  <th className="w-24 min-w-16 text-left hidden md:table-cell">{strings.LabelType}</th>
                  <th className="w-16 min-w-16 text-center">{strings.HeaderEpisodes}</th>
                  <th className="w-16 min-w-16 text-center hidden lg:table-cell">{strings.LabelRSSFeedPreventIndexing}</th>
                  <th className="w-48 min-w-24 grow hidden md:table-cell">{strings.LabelLastUpdate}</th>
                  <th className="w-16 text-left"></th>
                </tr>

                {feeds.map((feed) => (
                  <tr key={feed.id} className="cursor-pointer h-12" onClick={() => (setSelectedFeed(feed), setShowFeedModal(true))}>
                    <td>
                      <img src={coverUrl(feed)} className="h-auto w-full" />
                    </td>
                    <td className="w-48 max-w-64 min-w-24 text-left truncate">
                      <p className="truncate">{feed.meta.title}</p>
                    </td>
                    <td className="hidden xl:table-cell max-w-48">
                      <p className="truncate">{feed.slug}</p>
                    </td>
                    <td className="hidden md:table-cell">
                      <p>{entityTypeLabel(strings, feed.entityType)}</p>
                    </td>
                    <td className="text-center">
                      <p>{feed.episodes.length}</p>
                    </td>
                    <td className="text-center leading-none hidden lg:table-cell">
                      {feed.meta.preventIndexing && (
                        <p>
                          <span className="material-symbols text-2xl">check</span>
                        </p>
                      )}
                    </td>
                    <td className="text-center hidden md:table-cell">
                      {!!feed.updatedAt && (
                        <Tooltip direction="top" text={formatDatetime(feed.updatedAt, serverSettings?.dateFormat, serverSettings?.timeFormat)}>
                          <p className="text-gray-200">{dateDistanceFromNow(feed.updatedAt)}</p>
                        </Tooltip>
                      )}
                    </td>
                    <td className="text-center">
                      <IconBtn icon="delete" className="mx-0.5 text-white/70" borderless size={7} iconFontSize="1.25rem" outlined onClick={(e) => (e.stopPropagation(), deleteFeedClick(feed))} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SettingsContent>
      <ViewFeedModal open={showFeedModal} onOpenChange={setShowFeedModal} feed={selectedFeed} />
    </div>
  )
}
