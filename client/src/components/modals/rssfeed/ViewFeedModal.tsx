import type { RssFeedFull } from '@/api/types/config-b'
import { routerBasePath } from '@/config'
import { useStrings } from '@/lib/i18n'
import { TextInput } from '../../ui/TextInput'
import { Modal } from '../Modal'
import './ViewFeedModal.css'

/** Legacy `modals/rssfeed/ViewFeedModal.vue`: the feed URL (copyable), owner meta and episode titles. */
export function ViewFeedModal({ open, onOpenChange, feed }: { open: boolean; onOpenChange: (open: boolean) => void; feed: RssFeedFull | null }) {
  const strings = useStrings()
  const feedUrl = feed ? `${window.location.origin}${routerBasePath}${feed.feedUrl}` : ''

  return (
    <Modal open={open} onOpenChange={onOpenChange} name="rss-feed-view-modal" ariaLabel={strings.HeaderRSSFeedGeneral} width={700} height="unset">
      <div className="px-8 py-6 w-full text-sm rounded-lg bg-bg shadow-lg border border-black-300 relative overflow-hidden">
        {feed && (
          <div className="w-full">
            <p className="text-lg font-semibold mb-4">{strings.HeaderRSSFeedGeneral}</p>

            <div className="w-full relative">
              <TextInput value={feedUrl} readonly showCopy />
            </div>

            {feed.meta && (
              <div className="mt-5">
                <div className="flex py-0.5">
                  <div className="w-48">
                    <span className="text-white/60 uppercase text-sm">{strings.LabelRSSFeedPreventIndexing}</span>
                  </div>
                  <div>{feed.meta.preventIndexing ? 'Yes' : 'No'}</div>
                </div>
                {feed.meta.ownerName && (
                  <div className="flex py-0.5">
                    <div className="w-48">
                      <span className="text-white/60 uppercase text-sm">{strings.LabelRSSFeedCustomOwnerName}</span>
                    </div>
                    <div>{feed.meta.ownerName}</div>
                  </div>
                )}
                {feed.meta.ownerEmail && (
                  <div className="flex py-0.5">
                    <div className="w-48">
                      <span className="text-white/60 uppercase text-sm">{strings.LabelRSSFeedCustomOwnerEmail}</span>
                    </div>
                    <div>{feed.meta.ownerEmail}</div>
                  </div>
                )}
              </div>
            )}

            <div className="episodesTable mt-2">
              <div className="bg-primary/40 h-12 header">{strings.LabelEpisodeTitle}</div>
              <div className="scroller">
                {feed.episodes.map((episode) => (
                  <div key={episode.id} className="h-8 text-xs truncate">
                    {episode.title}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </Modal>
  )
}
