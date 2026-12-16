import { usePlayerStore } from '@/stores/player'

/** Legacy `pages/index.vue`: its route redirects to the current library before this renders. */
export function Page() {
  const streaming = usePlayerStore((s) => !!s.streamLibraryItem)
  return <div className={`page ${streaming ? 'streaming' : ''}`} />
}
