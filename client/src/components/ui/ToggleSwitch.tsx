import { Switch } from './shadcn/switch'

export interface ToggleSwitchProps {
  value: boolean
  onChange: (value: boolean) => void
  onColor?: string
  offColor?: string
  disabled?: boolean
  labeledBy?: string
  label?: string
  size?: 'sm' | 'md'
  className?: string
}

/** Legacy `ui/ToggleSwitch.vue` on the Radix switch. */
export function ToggleSwitch({ value, onChange, onColor = 'success', offColor = 'primary', disabled, labeledBy, label, size = 'md', className }: ToggleSwitchProps) {
  const cursor = size === 'sm' ? 16 : 20
  const bgColor = disabled ? 'bg-gray-300' : 'bg-white'
  return (
    <div className={className}>
      <Switch checked={value} onCheckedChange={onChange} disabled={disabled} aria-labelledby={labeledBy} aria-label={label} className={`${value ? `bg-${onColor}` : `bg-${offColor}`}${disabled ? ' cursor-not-allowed' : ''}`} style={{ width: cursor * 2 + 'px' }} thumbClassName={value ? `translate-x-5 ${bgColor}` : bgColor} thumbStyle={{ width: cursor + 'px', height: cursor + 'px' }} />
    </div>
  )
}
