import { Link } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import { useTasks } from '@/api/tasks'
import type { Task } from '@/api/types/misc'
import { useStrings } from '@/lib/i18n'
import { useSocketEvent } from '@/lib/socket'
import { useClickOutside } from '@/lib/use-click-outside'
import { ItemTaskRunningCard } from '../cards/ItemTaskRunningCard'
import { Tooltip } from '../ui/Tooltip'
import { LoadingSpinner } from './LoadingSpinner'
import './NotificationWidget.css'

function actionLink(task: Task): { to: string; search?: { tool: string } } | null {
  switch (task.action) {
    case 'download-podcast-episode':
      return { to: `/library/${task.data?.libraryId}/podcast/download-queue` }
    case 'encode-m4b':
      return { to: `/audiobook/${task.data?.libraryItemId}/manage`, search: { tool: 'm4b' } }
    case 'embed-metadata':
      return { to: `/audiobook/${task.data?.libraryItemId}/manage`, search: { tool: 'embed' } }
    case 'scan-item':
      return { to: `/item/${task.data?.libraryItemId}` }
    default:
      return null
  }
}

/** Legacy `widgets/NotificationWidget.vue`: the app bar tasks menu (running, failed or successful in the last minute). */
export function NotificationWidget({ className }: { className?: string }) {
  const strings = useStrings()
  const tasks = useTasks().data?.tasks ?? []
  const [showMenu, setShowMenu] = useState(false)
  const [tasksSeen, setTasksSeen] = useState<string[]>([])
  const ref = useRef<HTMLDivElement>(null)

  const tasksRunning = tasks.some((t) => !t.isFinished)
  const now = Date.now()
  const tasksToShow = tasks.filter((t) => !t.isFinished || ((t.isFailed || t.showSuccess) && (t.finishedAt ?? 0) > now - 1000 * 60)).sort((a, b) => b.startedAt - a.startedAt)
  const showUnseenSuccessIndicator = tasksToShow.some((t) => t.isFinished && !t.isFailed && !tasksSeen.includes(t.id))

  const markSeen = (ids: string[]) => setTasksSeen((seen) => [...seen, ...ids.filter((id) => !seen.includes(id))])

  useClickOutside(ref, () => setShowMenu(false))
  // A task that finishes while the menu is open counts as seen.
  useSocketEvent('task_finished', (task) => {
    if (showMenu) markSeen([task.id])
  })

  if (!tasksToShow.length) return null

  const clickShowMenu = () => {
    const next = !showMenu
    setShowMenu(next)
    if (next) markSeen(tasksToShow.map((t) => t.id))
  }

  return (
    <div ref={ref} className={`w-4 h-4 mx-3 relative ${className ?? ''}`}>
      <button
        type="button"
        className="w-10 sm:w-full relative h-full cursor-pointer"
        aria-haspopup="listbox"
        aria-expanded={showMenu}
        onClick={(e) => {
          e.stopPropagation()
          e.preventDefault()
          clickShowMenu()
        }}
      >
        <div className="flex h-full items-center justify-center">
          {tasksRunning ? (
            <Tooltip html text={strings.LabelTasks} direction="bottom" className="flex items-center">
              <LoadingSpinner />
            </Tooltip>
          ) : (
            <Tooltip html text={strings.LabelActivities} direction="bottom" className="flex items-center">
              <span className="material-symbols text-1.5xl" aria-label={strings.LabelActivities} role="button">
                notifications
              </span>
            </Tooltip>
          )}
        </div>
        {showUnseenSuccessIndicator && <div className="w-2 h-2 rounded-full bg-success pointer-events-none absolute -top-1 -right-0.5" />}
        {showUnseenSuccessIndicator && <div className="w-2 h-2 rounded-full bg-success/50 pointer-events-none absolute animate-ping -top-1 -right-0.5" />}
      </button>
      <div className="sm:w-80 w-full relative">
        <div className="absolute z-40 -mt-px w-40 sm:w-full bg-bg border border-black-200 shadow-lg rounded-md text-base ring-1 ring-black/5 overflow-auto focus:outline-hidden sm:text-sm globalTaskRunningMenu" style={showMenu ? undefined : { display: 'none' }}>
          <ul className="h-full w-full" role="listbox" aria-labelledby="listbox-label">
            {tasksToShow.map((task) => {
              const link = actionLink(task)
              return link ? (
                <Link key={task.id} to={link.to} search={link.search}>
                  <li className="text-gray-50 select-none relative hover:bg-black-400 py-1 cursor-pointer">
                    <ItemTaskRunningCard task={task} />
                  </li>
                </Link>
              ) : (
                <li key={task.id} className="text-gray-50 select-none relative hover:bg-black-400 py-1">
                  <ItemTaskRunningCard task={task} />
                </li>
              )
            })}
          </ul>
        </div>
      </div>
    </div>
  )
}
