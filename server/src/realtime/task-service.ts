import type { TaskHandle, TaskJSON, TaskPort, TaskString } from '../ports'
import type { PortContext } from '../ports/context'

/** Legacy `objects/Task.js`, built as `new Task()` + `setData(...)`. Legacy's `failedAt` is not in `toJSON()`, so it is not kept. */
export class Task implements TaskHandle {
  readonly id = crypto.randomUUID()
  readonly startedAt = Date.now()
  data: Record<string, unknown>
  private readonly title: string
  private readonly titleKey: string | null
  private readonly titleSubs: (string | number)[] | null
  private description: string | null
  private descriptionKey: string | null
  private descriptionSubs: (string | number)[] | null
  private error: string | null = null
  private errorKey: string | null = null
  private errorSubs: (string | number)[] | null = null
  private isFailed = false
  private isFinished = false
  private finishedAt: number | null = null

  constructor(
    readonly action: string,
    title: TaskString,
    description: TaskString | null,
    private readonly showSuccess: boolean,
    data: Record<string, unknown> = {}
  ) {
    this.data = { ...data }
    this.title = title.text
    this.titleKey = title.key || null
    this.titleSubs = title.subs || null
    this.description = description?.text || null
    this.descriptionKey = description?.key || null
    this.descriptionSubs = description?.subs || null
  }

  setFailed(msg: TaskString): void {
    this.error = msg.text
    this.errorKey = msg.key || null
    this.errorSubs = msg.subs || null
    this.isFailed = true
    this.setFinished()
  }

  setFinished(desc: TaskString | null = null, clearDescription = false): void {
    if (desc) {
      this.description = desc.text
      this.descriptionKey = desc.key || null
      this.descriptionSubs = desc.subs || null
    } else if (clearDescription) {
      this.description = null
      this.descriptionKey = null
      this.descriptionSubs = null
    }
    this.isFinished = true
    this.finishedAt = Date.now()
  }

  toJSON(): TaskJSON {
    return {
      id: this.id,
      action: this.action,
      data: { ...this.data },
      title: this.title,
      titleKey: this.titleKey,
      titleSubs: this.titleSubs,
      description: this.description,
      descriptionKey: this.descriptionKey,
      descriptionSubs: this.descriptionSubs,
      error: this.error,
      errorKey: this.errorKey,
      errorSubs: this.errorSubs,
      showSuccess: this.showSuccess,
      isFailed: this.isFailed,
      isFinished: this.isFinished,
      startedAt: this.startedAt,
      finishedAt: this.finishedAt
    }
  }
}

/** Legacy `TaskManager`; events go out through `ports().realtime` (legacy `SocketAuthority.emitter`). */
export class TaskService implements TaskPort {
  private tasks: TaskHandle[] = []
  private queuedTaskData: () => unknown = () => []

  constructor(private readonly ctx: PortContext) {}

  tasksJSON(): TaskJSON[] {
    return this.tasks.map((t) => t.toJSON())
  }

  createTask(action: string, title: TaskString, description: TaskString | null, showSuccess: boolean, data?: Record<string, unknown>): TaskHandle {
    return new Task(action, title, description, showSuccess, data)
  }

  addTask(task: TaskHandle): void {
    this.tasks.push(task)
    this.ctx.ports().realtime.emitter('task_started', task.toJSON())
  }

  createAndAddTask(action: string, title: TaskString, description: TaskString | null, showSuccess: boolean, data?: Record<string, unknown>): TaskHandle {
    const task = this.createTask(action, title, description, showSuccess, data)
    this.addTask(task)
    return task
  }

  taskFinished(task: TaskHandle): void {
    if (this.tasks.some((t) => t.id === task.id)) {
      this.tasks = this.tasks.filter((t) => t.id !== task.id)
      this.ctx.ports().realtime.emitter('task_finished', task.toJSON())
    }
  }

  createAndEmitFailedTask(action: string, title: TaskString, description: TaskString | null, error: TaskString): TaskHandle {
    const task = this.createTask(action, title, description, false)
    task.setFailed(error)
    this.ctx.ports().realtime.emitter('task_started', task.toJSON())
    return task
  }

  queuedEmbedMetadata(): unknown {
    return this.queuedTaskData()
  }

  useQueuedEmbedMetadata(fn: () => unknown): void {
    this.queuedTaskData = fn
  }
}
