import { useEffect, useRef, useState } from 'react'
import { loadLoggerData } from '@/api/logs'
import { updateServerSettings } from '@/api/settings'
import { SettingsContent } from '@/components/app/SettingsContent'
import { Dropdown } from '@/components/ui/Dropdown'
import { TextInput } from '@/components/ui/TextInput'
import { Tooltip } from '@/components/ui/Tooltip'
import { useStrings } from '@/lib/i18n'
import type { ServerLogEntry } from '@/lib/socket-events'
import { useSocket, useSocketEvent } from '@/lib/socket'
import { toast } from '@/lib/toast'
import { session, useSession } from '@/stores/session'
import './log.css'

const textColors = ['text-yellow-200', 'text-gray-400', 'text-info', 'text-warning', 'text-error', 'text-red-800', 'text-blue-400']
const bgColors = ['bg-yellow-200/10', 'bg-gray-400/10', 'bg-info/10', 'bg-warning/10', 'bg-error/10', 'bg-red-800/10', 'bg-blue-400/10']

/** Legacy `pages/config/log.vue`: today's server log, live through the socket log listener. Non-admins are redirected by the route. */
export function Page() {
  const strings = useStrings()
  const { socket } = useSocket()
  const initialLevel = useSession((s) => s.serverSettings?.logLevel)
  const [logLevel, setLogLevel] = useState(initialLevel)
  const [loadedLogs, setLoadedLogs] = useState<ServerLogEntry[]>([])
  const [search, setSearch] = useState<string | null>(null)
  const [searchText, setSearchText] = useState<string | null>(null)
  const searchTimeout = useRef<ReturnType<typeof setTimeout>>(undefined)
  const container = useRef<HTMLDivElement>(null)

  const logLevelItems = [
    // Legacy lists Trace only outside production builds.
    ...(import.meta.env.PROD ? [] : [{ text: 'Trace', value: 0 }]),
    { value: 1, text: strings.LabelLogLevelDebug },
    { value: 2, text: strings.LabelLogLevelInfo },
    { value: 3, text: strings.LabelLogLevelWarn }
  ]

  const logs = loadedLogs.filter((log) => {
    if (!(log.level >= (logLevel ?? NaN))) return false
    return searchText ? log.message.toLowerCase().includes(searchText) : true
  })

  // Legacy `init` once the socket exists, and `beforeDestroy`.
  useEffect(() => {
    if (!socket) return
    let active = true
    void loadLoggerData()
      .catch((error) => {
        console.error('Failed to load logger data', error)
        toast.error(strings.ToastFailedToLoadData)
        return []
      })
      .then((entries) => {
        if (!active) return
        setLoadedLogs(entries)
        socket.emit('set_log_listener', session.getState().serverSettings?.logLevel ?? 0)
      })
    return () => {
      active = false
      socket.emit('remove_log_listener')
    }
    // Reruns only for a new socket; the other values are read when it runs.
  }, [socket])

  useEffect(() => () => clearTimeout(searchTimeout.current), [])

  useSocketEvent('log', (entry) =>
    setLoadedLogs((list) => {
      const next = [...list, entry]
      // Dont let logs get too large
      return next.length > 5050 ? next.slice(-5000) : next
    })
  )

  // Legacy `updated`: keep the newest entry in view after every render.
  useEffect(() => {
    const el = container.current
    if (el) el.scrollTop = el.scrollHeight - el.clientHeight
  })

  const inputUpdate = (value: string) => {
    setSearch(value)
    clearTimeout(searchTimeout.current)
    searchTimeout.current = setTimeout(() => setSearchText(!value || !value.trim() ? '' : value.toLowerCase().trim()), 500)
  }

  const logLevelUpdated = (value: number) => {
    setLogLevel(value)
    void updateServerSettings({ logLevel: Number(value) })
    socket?.emit('set_log_listener', value)
  }

  return (
    <div>
      <SettingsContent
        headerText={strings.HeaderLogs}
        description={strings.MessageLogsDescription}
        headerItems={
          <Tooltip html text={strings.LabelClickForMoreInfo} className="inline-flex ml-2">
            <a href="https://audiobookshelf.org/docs/documentation/server-management/server-logs" target="_blank" rel="noreferrer" className="inline-flex" aria-label={strings.LabelClickForMoreInfo}>
              <span className="material-symbols text-xl w-5 text-gray-200">help_outline</span>
            </a>
          </Tooltip>
        }
      >
        <div className="flex justify-between mb-2 place-items-end">
          <TextInput value={search} onChange={inputUpdate} placeholder={strings.PlaceholderSearch} clearable className="w-full sm:w-40 h-8 text-sm sm:mb-0" />

          <Dropdown value={logLevel} onChange={logLevelUpdated} label={strings.LabelServerLogLevel} items={logLevelItems} className="w-full sm:w-44" />
        </div>

        <div className="relative">
          <div ref={container} id="log-container" className="relative w-full h-full bg-primary border-bg overflow-x-hidden overflow-y-auto text-red shadow-inner rounded-md" style={{ minHeight: '550px' }}>
            {logs.map((log, index) => (
              <div key={index} className={`flex flex-nowrap px-2 py-1 items-start text-sm ${bgColors[log.level]}`}>
                <p className="text-gray-400 w-36 font-mono text-xs">{log.timestamp}</p>
                <p className={`font-semibold w-12 text-right text-sm ${textColors[log.level]}`}>{log.levelName}</p>
                <p className="px-4 logmessage">{log.message}</p>
              </div>
            ))}
          </div>

          {!logs.length && (
            <div className="absolute top-0 left-0 w-full h-full flex flex-col items-center justify-center text-center">
              <p className="text-xl text-gray-200 mb-2">{strings.MessageNoLogs}</p>
            </div>
          )}
        </div>
      </SettingsContent>
    </div>
  )
}
