import { useStrings } from '@/lib/i18n'
import { Tooltip } from '../ui/Tooltip'

/** Legacy `widgets/ExplicitIndicator.vue`. */
export function ExplicitIndicator() {
  const strings = useStrings()
  return (
    <Tooltip html text={strings.LabelExplicit} direction="top">
      <span className="material-symbols fill text-sm ml-1 block!">explicit</span>
    </Tooltip>
  )
}
