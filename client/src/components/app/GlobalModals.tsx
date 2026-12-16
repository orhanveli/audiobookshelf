import { EditModal as AuthorEditModal } from '../modals/authors/EditModal'
import { BatchQuickMatchModel } from '../modals/BatchQuickMatchModel'
import { AddCreateModal as CollectionsAddCreateModal } from '../modals/collections/AddCreateModal'
import { EditModal as CollectionEditModal } from '../modals/collections/EditModal'
import { EditModal as ItemEditModal } from '../modals/item/EditModal'
import { AddCreateModal as PlaylistsAddCreateModal } from '../modals/playlists/AddCreateModal'
import { EditModal as PlaylistEditModal } from '../modals/playlists/EditModal'
import { EditEpisode } from '../modals/podcast/EditEpisode'
import { ViewEpisode } from '../modals/podcast/ViewEpisode'
import { RawCoverPreviewModal } from '../modals/RawCoverPreviewModal'
import { OpenCloseModal as RssFeedOpenCloseModal } from '../modals/rssfeed/OpenCloseModal'
import { ShareModal } from '../modals/ShareModal'

/** The global modals of legacy `layouts/default.vue`, in its order; each reads its own slot from `useUiStore().modals`. */
export function GlobalModals() {
  return (
    <>
      <ItemEditModal />
      <CollectionsAddCreateModal />
      <CollectionEditModal />
      <PlaylistsAddCreateModal />
      <PlaylistEditModal />
      <EditEpisode />
      <ViewEpisode />
      <AuthorEditModal />
      <BatchQuickMatchModel />
      <RssFeedOpenCloseModal />
      <RawCoverPreviewModal />
      <ShareModal />
    </>
  )
}
