export interface FilterSelectItem {
  text: string
  value: string
  sublist?: boolean
}

export interface FilterSelectProps {
  value: string
  /** Legacy `v-model` input. */
  onChange: (value: string) => void
  items: FilterSelectItem[]
  /** Legacy `@change` (fired after the value changes, also when it resets to `all`). */
  onCommit?: (value: string) => void
  /** Legacy `class` at the call site; applied to the component's own root element. */
  className?: string
}

/** Stub of legacy `components/controls/FilterSelect.vue`; Task 4 overwrites it and keeps these props. */
export function FilterSelect(_props: FilterSelectProps) {
  return null
}
