import { useStrings } from '@/lib/i18n'
import { Tooltip } from '../ui/Tooltip'

/** Legacy `widgets/AlreadyInLibraryIndicator.vue`. */
export function AlreadyInLibraryIndicator() {
  const strings = useStrings()
  return (
    <Tooltip html text={strings.LabelAlreadyInYourLibrary} direction="top" className="inline-flex">
      <span className="material-symbols ml-1 text-sm text-success">check_circle</span>
    </Tooltip>
  )
}
