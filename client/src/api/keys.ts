/**
 * Query keys. Areas add keys under their own root in their own `api/<area>.ts`.
 * An item is written to the cache with a prefix write, `queryClient.setQueriesData({ queryKey: ['items', id] }, item)`,
 * so every cached variant gets it; `setQueryData(qk.item(id))` would hash `['items', id, undefined]` and miss them.
 */
export const qk = {
  libraries: () => ['libraries'] as const,
  /** The library with filterdata, issues and numUserPlaylists. */
  library: (id: string) => ['libraries', id] as const,
  libraryCollections: (id: string) => ['libraries', id, 'collections'] as const,
  libraryPlaylists: (id: string) => ['libraries', id, 'playlists'] as const,
  libraryEntities: (id: string, entity: string, params: Record<string, unknown>) => ['libraries', id, 'entities', entity, params] as const,
  personalized: (id: string) => ['libraries', id, 'personalized'] as const,
  item: (id: string, params?: Record<string, unknown>) => ['items', id, params] as const,
  searchProviders: () => ['searchProviders'] as const,
  tasks: () => ['tasks'] as const
}
