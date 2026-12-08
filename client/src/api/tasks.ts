import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/http'
import { qk } from './keys'
import { queryClient } from './query-client'
import type { Task, TasksResponse } from './types/misc'

interface TasksPayload {
  tasks?: Task[]
  queuedTaskData?: { embedMetadata?: { libraryItemId: string }[] }
}

/** Legacy `default.vue` `loadTasks`: `GET /api/tasks?include=queue`. */
async function fetchTasks(): Promise<TasksResponse> {
  const payload = await api.get<TasksPayload>('/api/tasks', { query: { include: 'queue' } })
  return { tasks: payload.tasks ?? [], queuedEmbedLIds: payload.queuedTaskData?.embedMetadata?.map((td) => td.libraryItemId) ?? [] }
}

export function useTasks() {
  return useQuery({ queryKey: qk.tasks(), queryFn: fetchTasks })
}

/** Legacy `tasks/addUpdateTask`: replace by id, else drop the same action for the same item and append. */
export function addUpdateTask(task: Task): void {
  queryClient.setQueryData<TasksResponse>(qk.tasks(), (old) => {
    const data = old ?? { tasks: [], queuedEmbedLIds: [] }
    if (data.tasks.some((t) => t.id === task.id)) return { ...data, tasks: data.tasks.map((t) => (t.id === task.id ? task : t)) }
    const tasks = data.tasks.filter((t) => !t.data?.libraryItemId || t.action !== task.action || t.data.libraryItemId !== task.data?.libraryItemId)
    return { ...data, tasks: [...tasks, task] }
  })
}

/** Legacy `tasks/addQueuedEmbedLId` / `removeQueuedEmbedLId` (socket `metadata_embed_queue_update`). */
export function setEmbedQueued(libraryItemId: string, queued: boolean): void {
  queryClient.setQueryData<TasksResponse>(qk.tasks(), (old) => {
    const data = old ?? { tasks: [], queuedEmbedLIds: [] }
    if (!queued) return { ...data, queuedEmbedLIds: data.queuedEmbedLIds.filter((id) => id !== libraryItemId) }
    return data.queuedEmbedLIds.includes(libraryItemId) ? data : { ...data, queuedEmbedLIds: [...data.queuedEmbedLIds, libraryItemId] }
  })
}
