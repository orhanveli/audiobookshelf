import { getString, useStrings } from '@/lib/i18n'
import { useUserSettings } from '@/stores/user-settings'
import { Tooltip } from '../ui/Tooltip'

export interface PlayerPlaybackControlsProps {
  loading?: boolean
  seekLoading?: boolean
  paused?: boolean
  hasNextChapter?: boolean
  hasNextItemInQueue?: boolean
  onPlayPause: () => void
  onPrevChapter: () => void
  onNext: () => void
  onJumpForward: () => void
  onJumpBackward: () => void
}

const prevent = (e: { preventDefault(): void }) => e.preventDefault()

function getJumpText(amount: number, prefix: string): string {
  if (!amount) return prefix
  const formattedTime = amount <= 60 ? getString('LabelTimeDurationXSeconds', [amount]) : getString('LabelTimeDurationXMinutes', [Math.floor(amount / 60)])
  return `${prefix} - ${formattedTime}`
}

/** Legacy `player/PlayerPlaybackControls.vue`. */
export function PlayerPlaybackControls({ loading, seekLoading, paused, hasNextChapter, hasNextItemInQueue, onPlayPause, onPrevChapter, onNext, onJumpForward, onJumpBackward }: PlayerPlaybackControlsProps) {
  const strings = useStrings()
  const jumpForwardAmount = useUserSettings((s) => s.settings.jumpForwardAmount)
  const jumpBackwardAmount = useUserSettings((s) => s.settings.jumpBackwardAmount)
  const jumpForwardText = getJumpText(jumpForwardAmount, strings.ButtonJumpForward)
  const jumpBackwardText = getJumpText(jumpBackwardAmount, strings.ButtonJumpBackward)
  const hasNext = !!hasNextItemInQueue || !!hasNextChapter
  const hasNextLabel = hasNextItemInQueue && !hasNextChapter ? strings.ButtonNextItemInQueue : strings.ButtonNextChapter
  const click = (fn: () => void) => (e: { stopPropagation(): void }) => {
    e.stopPropagation()
    fn()
  }

  return (
    <div className="flex justify-center pt-4 pb-2 lg:pt-0 lg:pb-2">
      <div className="flex items-center justify-center grow">
        {!loading ? (
          <>
            <Tooltip html direction="top" text={strings.ButtonPreviousChapter} className="mr-4 lg:mr-8">
              <button aria-label={strings.ButtonPreviousChapter} className="text-gray-300" onMouseDown={prevent} onMouseUp={prevent} onClick={click(onPrevChapter)}>
                <span className="material-symbols text-2xl sm:text-3xl">first_page</span>
              </button>
            </Tooltip>
            <Tooltip html direction="top" text={jumpBackwardText}>
              <button aria-label={jumpBackwardText} className="text-gray-300" onMouseDown={prevent} onMouseUp={prevent} onClick={click(onJumpBackward)}>
                <span className="material-symbols text-2xl sm:text-3xl">replay</span>
              </button>
            </Tooltip>
            <button aria-label={paused ? strings.ButtonPlay : strings.ButtonPause} className={`p-2 shadow-xs bg-accent flex items-center justify-center rounded-full text-primary mx-4 lg:mx-8 ${seekLoading ? 'animate-spin' : ''}`} onMouseDown={prevent} onMouseUp={prevent} onClick={click(onPlayPause)}>
              <span className="material-symbols fill text-2xl">{seekLoading ? 'autorenew' : paused ? 'play_arrow' : 'pause'}</span>
            </button>
            <Tooltip html direction="top" text={jumpForwardText}>
              <button aria-label={jumpForwardText} className="text-gray-300" onMouseDown={prevent} onMouseUp={prevent} onClick={click(onJumpForward)}>
                <span className="material-symbols text-2xl sm:text-3xl">forward_media</span>
              </button>
            </Tooltip>
            <Tooltip html direction="top" text={hasNextLabel} className="ml-4 lg:ml-8">
              <button aria-label={hasNextLabel} disabled={!hasNext} className="text-gray-300 disabled:text-gray-500" onMouseDown={prevent} onMouseUp={prevent} onClick={click(() => hasNext && onNext())}>
                <span className="material-symbols text-2xl sm:text-3xl">last_page</span>
              </button>
            </Tooltip>
          </>
        ) : (
          <div className="cursor-pointer p-2 shadow-xs bg-accent flex items-center justify-center rounded-full text-primary mx-8 animate-spin">
            <span className="material-symbols text-2xl">autorenew</span>
          </div>
        )}
      </div>
    </div>
  )
}
