import { create } from 'zustand'

type ByItem<T> = Record<string, T>

interface TaskProgressState {
  /** libraryItemId → audio file ino → progress text (`'42%'`). */
  audioFilesEncoding: ByItem<ByItem<string>>
  /** libraryItemId → audio file ino → finished. */
  audioFilesFinished: ByItem<ByItem<boolean>>
  /** libraryItemId → progress text. */
  taskProgress: ByItem<string>
  updateAudioFilesEncoding: (p: { libraryItemId: string; ino: string; progress: string }) => void
  updateAudioFilesFinished: (p: { libraryItemId: string; ino: string; finished: boolean }) => void
  updateTaskProgress: (p: { libraryItemId: string; progress: string }) => void
}

/** The three progress maps of legacy `store/tasks.js` (socket `track_*` and `task_progress`). */
export const useTaskProgress = create<TaskProgressState>()((set) => ({
  audioFilesEncoding: {},
  audioFilesFinished: {},
  taskProgress: {},
  updateAudioFilesEncoding: ({ libraryItemId, ino, progress }) => set((s) => ({ audioFilesEncoding: { ...s.audioFilesEncoding, [libraryItemId]: { ...s.audioFilesEncoding[libraryItemId], [ino]: progress } } })),
  updateAudioFilesFinished: ({ libraryItemId, ino, finished }) => set((s) => ({ audioFilesFinished: { ...s.audioFilesFinished, [libraryItemId]: { ...s.audioFilesFinished[libraryItemId], [ino]: finished } } })),
  updateTaskProgress: ({ libraryItemId, progress }) => set((s) => ({ taskProgress: { ...s.taskProgress, [libraryItemId]: progress } }))
}))
