import type { RefObject } from 'react'
import type { LibraryFolder, LibrarySettings, MediaType } from '@/api/types/library'

/** `EditModal`'s working copy of a library (legacy `libraryCopy`). */
export interface LibraryCopy {
  name: string
  provider: string
  folders: LibraryFolder[]
  icon: string
  mediaType: MediaType
  settings: LibrarySettings
}

/** What a tab emits: the keys it changed; `settings` keys are merged one by one. */
export type LibraryUpdate = Partial<Omit<LibraryCopy, 'settings'>> & { settings?: Partial<LibrarySettings> }

/** Legacy `$refs.tabComponent.checkBlurExpressionInput()`: true when it only blurred an input, so the save waits. */
export interface LibraryTabHandle {
  checkBlurExpressionInput: () => boolean
}

export interface LibraryTabProps {
  library: LibraryCopy
  onUpdate: (update: LibraryUpdate) => void
  handleRef?: RefObject<LibraryTabHandle | null>
}
