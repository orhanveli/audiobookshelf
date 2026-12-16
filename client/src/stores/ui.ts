import { create } from 'zustand'
import type { LibraryItem, PodcastEpisode } from '@/api/types/library-item'
import type { Author, Collection, MediaItemShare, Playlist, PlaylistItemRef, RssFeedEntity } from '@/api/types/misc'

export type EditItemTab = 'details' | 'cover' | 'chapters' | 'files' | 'match' | 'episodes' | 'schedule' | 'tools'

/** One variant per legacy global modal flag. */
export type GlobalModal =
  | { kind: 'editItem'; libraryItem: LibraryItem; tab?: EditItemTab }
  | { kind: 'collections'; libraryItem: LibraryItem }
  | { kind: 'batchCollections' }
  | { kind: 'editCollection'; collection: Collection }
  | { kind: 'playlists'; items: PlaylistItemRef[] }
  | { kind: 'editPlaylist'; playlist: Playlist }
  | { kind: 'editEpisode'; libraryItem: LibraryItem; episode: PodcastEpisode; tab?: 'details' | 'match' }
  | { kind: 'viewEpisode'; libraryItem: LibraryItem; episode: PodcastEpisode }
  | { kind: 'editAuthor'; author: Author }
  | { kind: 'batchQuickMatch' }
  | { kind: 'rssFeed'; entity: RssFeedEntity }
  | { kind: 'rawCover'; url: string }
  | { kind: 'share'; libraryItem: LibraryItem; share: MediaItemShare | null }

type ModalSlots = Partial<{ [K in GlobalModal['kind']]: Extract<GlobalModal, { kind: K }> }>

/** Legacy `confirmPromptOptions`. */
export interface ConfirmOptions {
  message: string
  callback: (confirmed: boolean, checkboxValue?: boolean) => void
  checkboxLabel?: string
  checkboxDefaultValue?: boolean
  yesButtonText?: string
  yesButtonColor?: string
  persistent?: boolean
  allowHtml?: boolean
  type?: 'yesNo' | 'confirm'
}

/** What bookshelf batch selection stores per item (legacy `globals.selectedMediaItems`; matched by `id`). */
export interface SelectedMediaItem {
  id: string
  mediaType: 'book' | 'podcast'
  hasTracks?: boolean
  [extra: string]: unknown
}

export interface ReaderState {
  libraryItem: LibraryItem
  keepProgress: boolean
  fileId: string | null
}

interface UiState {
  modals: ModalSlots
  openGlobalModal: (m: GlobalModal) => void
  closeGlobalModal: (kind: GlobalModal['kind']) => void
  confirm: ConfirmOptions | null
  showConfirm: (o: ConfirmOptions) => void
  closeConfirm: () => void
  reader: ReaderState | null
  openReader: (r: ReaderState) => void
  closeReader: () => void
  /** Open modal ids (legacy `openModal` / `innerModalOpen`), for hotkey routing. */
  modalStack: string[]
  pushModal: (id: string) => void
  popModal: (id: string) => void
  selectedMediaItems: SelectedMediaItem[]
  toggleMediaItemSelected: (i: SelectedMediaItem) => void
  setMediaItemSelected: (i: SelectedMediaItem, selected: boolean) => void
  resetSelectedMediaItems: () => void
  processingBatch: boolean
  setProcessingBatch: (v: boolean) => void
  developerMode: boolean
  setDeveloperMode: (v: boolean) => void
  lastBookshelfScrollData: Record<string, { scrollTop: number; path: string }>
  setLastBookshelfScrollData: (name: string, d: { scrollTop: number; path: string }) => void
  bookshelfBookIds: string[]
  setBookshelfBookIds: (ids: string[] | null) => void
  episodeTableEpisodeIds: string[]
  setEpisodeTableEpisodeIds: (ids: string[] | null) => void
  previousPath: string | null
  setPreviousPath: (p: string | null) => void
}

export const useUiStore = create<UiState>()((set) => ({
  modals: {},
  openGlobalModal: (m) => set((s) => ({ modals: { ...s.modals, [m.kind]: m } })),
  closeGlobalModal: (kind) =>
    set((s) => {
      const modals = { ...s.modals }
      delete modals[kind]
      return { modals }
    }),
  confirm: null,
  showConfirm: (o) => set({ confirm: o }),
  closeConfirm: () => set({ confirm: null }),
  reader: null,
  openReader: (r) => set({ reader: r }),
  closeReader: () => set({ reader: null }),
  modalStack: [],
  pushModal: (id) => set((s) => ({ modalStack: [...s.modalStack.filter((m) => m !== id), id] })),
  popModal: (id) => set((s) => ({ modalStack: s.modalStack.filter((m) => m !== id) })),
  selectedMediaItems: [],
  toggleMediaItemSelected: (i) => set((s) => ({ selectedMediaItems: s.selectedMediaItems.some((x) => x.id === i.id) ? s.selectedMediaItems.filter((x) => x.id !== i.id) : [...s.selectedMediaItems, i] })),
  setMediaItemSelected: (i, selected) =>
    set((s) => {
      const isSelected = s.selectedMediaItems.some((x) => x.id === i.id)
      if (isSelected && !selected) return { selectedMediaItems: s.selectedMediaItems.filter((x) => x.id !== i.id) }
      if (selected && !isSelected) return { selectedMediaItems: [...s.selectedMediaItems, i] }
      return {}
    }),
  resetSelectedMediaItems: () => set({ selectedMediaItems: [] }),
  processingBatch: false,
  setProcessingBatch: (v) => set({ processingBatch: v }),
  developerMode: false,
  setDeveloperMode: (v) => set({ developerMode: v }),
  lastBookshelfScrollData: {},
  setLastBookshelfScrollData: (name, d) => set((s) => ({ lastBookshelfScrollData: { ...s.lastBookshelfScrollData, [name]: d } })),
  bookshelfBookIds: [],
  setBookshelfBookIds: (ids) => set({ bookshelfBookIds: ids || [] }),
  episodeTableEpisodeIds: [],
  setEpisodeTableEpisodeIds: (ids) => set({ episodeTableEpisodeIds: ids || [] }),
  previousPath: null,
  setPreviousPath: (p) => set({ previousPath: p })
}))
