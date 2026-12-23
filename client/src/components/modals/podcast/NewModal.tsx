import { apiErrorText } from '@/lib/http'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { useCurrentLibrary } from '@/api/libraries'
import { createPodcast } from '@/api/podcasts'
import type { LibraryFolder } from '@/api/types/library'
import type { ItunesPodcast, PodcastFeed } from '@/api/types/podcasts'
import { podcastTypes } from '@/lib/constants'
import { useStrings } from '@/lib/i18n'
import { sanitizeFilename } from '@/lib/sanitize'
import { toast } from '@/lib/toast'
import { Btn } from '../../ui/Btn'
import { Checkbox } from '../../ui/Checkbox'
import { Dropdown } from '../../ui/Dropdown'
import { MultiSelect } from '../../ui/MultiSelect'
import { TextareaWithLabel } from '../../ui/TextareaWithLabel'
import { TextInputWithLabel } from '../../ui/TextInputWithLabel'
import { Modal } from '../Modal'

export interface NewModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The iTunes search result picked, `null` for a feed URL typed in. */
  podcastData: ItunesPodcast | null
  podcastFeedData: PodcastFeed | null
}

interface NewPodcast {
  title: string
  author: string
  description: string
  releaseDate: string
  genres: string[]
  feedUrl: string
  imageUrl: string
  itunesPageUrl: string
  itunesId: string | number
  itunesArtistId: string | number
  autoDownloadEpisodes: boolean
  language: string
  explicit: boolean
  type: string
}

const emptyPodcast: NewPodcast = { title: '', author: '', description: '', releaseDate: '', genres: [], feedUrl: '', imageUrl: '', itunesPageUrl: '', itunesId: '', itunesArtistId: '', autoDownloadEpisodes: false, language: '', explicit: false, type: '' }

/** Legacy `Path.join(folderPath, name)` (posix) for a server folder path and a sanitized file name (no separators). */
export function joinFolderPath(folderPath: string, name: string): string {
  const joined = [folderPath, name].filter(Boolean).join('/').replace(/\/+/g, '/')
  return joined.length > 1 ? joined.replace(/\/$/, '') : joined
}

/** Legacy `folderUpdated`: the podcast's folder path from the selected folder and the sanitized title. */
function fullPathFor(folder: LibraryFolder | undefined, title: string): string {
  if (!folder?.fullPath || !title) return ''
  return joinFolderPath(folder.fullPath, sanitizeFilename(title) || '')
}

/** Legacy `components/modals/podcast/NewModal.vue`: create a podcast from an iTunes result or an RSS feed. */
export function NewModal({ open, onOpenChange, podcastData, podcastFeedData }: NewModalProps) {
  const strings = useStrings()
  const navigate = useNavigate()
  const currentLibrary = useCurrentLibrary()
  const folders = currentLibrary?.folders || []
  const folderItems = folders.map((fold) => ({ value: fold.id, text: fold.fullPath }))
  const [processing, setProcessing] = useState(false)
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null)
  const [podcast, setPodcast] = useState<NewPodcast>(emptyPodcast)
  const fullPath = fullPathFor(
    folders.find((f) => f.id === selectedFolderId),
    podcast.title
  )
  const set = (patch: Partial<NewPodcast>) => setPodcast((p) => ({ ...p, ...patch }))
  const title = podcastData?.title

  // Legacy `init` on open: prefer the iTunes data, else the feed's metadata.
  useEffect(() => {
    if (!open) return
    const data = podcastData
    const feed = podcastFeedData?.metadata
    setPodcast({
      title: data?.title || feed?.title || '',
      author: data?.artistName || feed?.author || '',
      description: data?.description || feed?.descriptionPlain || '',
      releaseDate: data?.releaseDate || '',
      genres: data?.genres || feed?.categories || [],
      feedUrl: data?.feedUrl || feed?.feedUrl || '',
      imageUrl: data?.cover || feed?.image || '',
      itunesPageUrl: data?.pageUrl || '',
      itunesId: data?.id || '',
      itunesArtistId: data?.artistId || '',
      language: data?.language || feed?.language || '',
      autoDownloadEpisodes: false,
      type: data?.type || feed?.type || 'episodic',
      // Same rule as the server's OPML import; legacy takes only lower case.
      explicit: data?.explicit || /^\s*(yes|true)\s*$/i.test(String(feed?.explicit))
    })
    if (folderItems[0]) setSelectedFolderId(folderItems[0].value)
    // Runs on open only, like the legacy `show` watcher.
  }, [open])

  const items = podcastTypes.map((e) => ({ text: strings[e.descriptionKey] || e.text, value: e.value as string }))

  const submit = () => {
    if (!currentLibrary) return
    const podcastPayload = {
      path: fullPath,
      folderId: selectedFolderId,
      libraryId: currentLibrary.id,
      media: {
        metadata: {
          title: podcast.title,
          author: podcast.author,
          description: podcast.description,
          releaseDate: podcast.releaseDate,
          genres: [...podcast.genres],
          feedUrl: podcast.feedUrl,
          imageUrl: podcast.imageUrl,
          itunesPageUrl: podcast.itunesPageUrl,
          itunesId: podcast.itunesId,
          itunesArtistId: podcast.itunesArtistId,
          language: podcast.language,
          explicit: podcast.explicit,
          type: podcast.type
        },
        autoDownloadEpisodes: podcast.autoDownloadEpisodes
      }
    }
    setProcessing(true)
    createPodcast(podcastPayload)
      .then((libraryItem) => {
        setProcessing(false)
        toast.success(strings.ToastPodcastCreateSuccess)
        onOpenChange(false)
        void navigate({ to: '/item/$id', params: { id: libraryItem.id } })
      })
      .catch((error: unknown) => {
        console.error('Failed to create podcast', error)
        setProcessing(false)
        toast.error(apiErrorText(error) || strings.ToastPodcastCreateFailed)
      })
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      name="new-podcast-modal"
      title={title || undefined}
      ariaLabel={podcast.title || strings.HeaderDetails}
      width={1000}
      height="unset"
      processing={processing}
      outerContent={
        <div className="absolute top-0 left-0 p-5 w-3/4 overflow-hidden">
          <p className="text-xl md:text-3xl text-white truncate">{title}</p>
        </div>
      }
    >
      <div className="p-2 md:p-8 w-full text-sm py-2 rounded-lg bg-bg shadow-lg border border-black-300 relative overflow-x-hidden overflow-y-auto" style={{ minHeight: '400px', maxHeight: '80vh' }}>
        <div className="w-full">
          <p className="text-lg font-semibold mb-2 px-2">{strings.HeaderDetails}</p>

          {podcast.imageUrl && (
            <div className="p-2 w-full">
              <img src={podcast.imageUrl} alt="" className="h-16 w-16 object-contain" />
            </div>
          )}
          <div className="flex flex-wrap">
            <div className="w-full md:w-1/2 p-2">
              <TextInputWithLabel value={podcast.title} onChange={(v) => set({ title: v })} label={strings.LabelTitle} />
            </div>
            <div className="w-full md:w-1/2 p-2">
              <TextInputWithLabel value={podcast.author} onChange={(v) => set({ author: v })} label={strings.LabelAuthor} />
            </div>
          </div>
          <div className="flex flex-wrap">
            <div className="w-full md:w-1/2 p-2">
              <TextInputWithLabel value={podcast.feedUrl} onChange={(v) => set({ feedUrl: v })} label={strings.LabelFeedURL} readonly />
            </div>
            <div className="w-full md:w-1/2 p-2">
              <MultiSelect value={podcast.genres} onChange={(v) => set({ genres: v })} items={podcast.genres} label={strings.LabelGenres} />
            </div>
          </div>
          <div className="flex flex-wrap">
            <div className="md:w-1/4 p-2">
              <Dropdown label={strings.LabelPodcastType} value={podcast.type} onChange={(v) => set({ type: v })} items={items} small />
            </div>
            <div className="md:w-1/4 p-2">
              <TextInputWithLabel value={podcast.language} onChange={(v) => set({ language: v })} label={strings.LabelLanguage} />
            </div>
            <div className="md:w-1/4 px-2 pt-7">
              <Checkbox value={podcast.explicit} onChange={(v) => set({ explicit: v })} label={strings.LabelExplicit} checkboxBg="primary" borderColor="gray-600" labelClass="pl-2 text-base font-semibold" />
            </div>
          </div>
          <div className="p-2 w-full">
            <TextareaWithLabel value={podcast.description} onChange={(v) => set({ description: v })} label={strings.LabelDescription} rows={3} />
          </div>
          <div className="flex flex-wrap">
            <div className="w-full md:w-1/2 p-2">
              <Dropdown value={selectedFolderId} onChange={setSelectedFolderId} items={folderItems} disabled={processing} label={strings.LabelFolder} />
            </div>
            <div className="w-full md:w-1/2 p-2">
              <TextInputWithLabel value={fullPath} label={`${strings.LabelPodcast} ${strings.LabelPath}`} inputClass="h-10" readonly />
            </div>
          </div>
        </div>
        <div className="flex items-center py-4 px-2">
          <div className="grow" />
          <div className="px-4">
            <Checkbox value={podcast.autoDownloadEpisodes} onChange={(v) => set({ autoDownloadEpisodes: v })} label={strings.LabelAutoDownloadEpisodes} checkboxBg="primary" borderColor="gray-600" labelClass="pl-2 text-sm md:text-base font-semibold" />
          </div>
          <Btn color="bg-success" onClick={submit}>
            {strings.ButtonSubmit}
          </Btn>
        </div>
      </div>
    </Modal>
  )
}
