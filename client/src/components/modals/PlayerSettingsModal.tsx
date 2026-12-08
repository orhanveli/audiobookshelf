import { getString, useStrings } from '@/lib/i18n'
import { updateUserSettings, useUserSettings } from '@/stores/user-settings'
import { SelectInput } from '../ui/SelectInput'
import { ToggleSwitch } from '../ui/ToggleSwitch'
import { Modal } from './Modal'

export interface PlayerSettingsModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

/** Legacy `modals/PlayerSettingsModal.vue`: chapter track, jump amounts and rate step, saved to the user settings. */
export function PlayerSettingsModal({ open, onOpenChange }: PlayerSettingsModalProps) {
  const strings = useStrings()
  const settings = useUserSettings((s) => s.settings)
  const jumpValues = [
    { text: getString('LabelTimeDurationXSeconds', ['10']), value: 10 },
    { text: getString('LabelTimeDurationXSeconds', ['15']), value: 15 },
    { text: getString('LabelTimeDurationXSeconds', ['30']), value: 30 },
    { text: getString('LabelTimeDurationXSeconds', ['60']), value: 60 },
    { text: getString('LabelTimeDurationXMinutes', ['2']), value: 120 },
    { text: getString('LabelTimeDurationXMinutes', ['5']), value: 300 }
  ]

  return (
    <Modal open={open} onOpenChange={onOpenChange} name="player-settings" title={strings.HeaderPlayerSettings} width={500} height="unset">
      <div className="w-full rounded-lg bg-bg box-shadow-md overflow-y-auto overflow-x-hidden p-4" style={{ maxHeight: '80vh', minHeight: '40vh' }}>
        <h3 className="text-xl font-semibold mb-8">{strings.HeaderPlayerSettings}</h3>
        <div className="flex items-center mb-4">
          <ToggleSwitch value={!!settings.useChapterTrack} onChange={(useChapterTrack) => updateUserSettings({ useChapterTrack })} label={strings.LabelUseChapterTrack} />
          <div className="pl-4">
            <span>{strings.LabelUseChapterTrack}</span>
          </div>
        </div>
        <div className="flex items-center mb-4">
          <SelectInput value={settings.jumpForwardAmount} label={strings.LabelJumpForwardAmount} menuMaxHeight="250px" items={jumpValues} onChange={(jumpForwardAmount) => updateUserSettings({ jumpForwardAmount })} />
        </div>
        <div className="flex items-center mb-4">
          <SelectInput value={settings.jumpBackwardAmount} label={strings.LabelJumpBackwardAmount} menuMaxHeight="250px" items={jumpValues} onChange={(jumpBackwardAmount) => updateUserSettings({ jumpBackwardAmount })} />
        </div>
        <div className="flex items-center mb-4">
          <SelectInput value={settings.playbackRateIncrementDecrement} label={strings.LabelPlaybackRateIncrementDecrement} menuMaxHeight="250px" items={[0.1, 0.05]} onChange={(playbackRateIncrementDecrement) => updateUserSettings({ playbackRateIncrementDecrement })} />
        </div>
      </div>
    </Modal>
  )
}
