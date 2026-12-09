import { create } from 'zustand'

interface LibraryState {
  currentLibraryId: string | null
  setCurrentLibraryId: (id: string | null) => void
}

export const useLibraryStore = create<LibraryState>()((set) => ({
  currentLibraryId: null,
  setCurrentLibraryId: (id) => set({ currentLibraryId: id })
}))
