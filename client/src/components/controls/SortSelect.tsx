export interface SortSelectItem {
  text: string
  value: string
}

export interface SortSelectProps {
  value: string
  /** Legacy `v-model` input. */
  onChange: (value: string) => void
  descending: boolean
  /** Legacy `descending.sync`. */
  onDescendingChange: (descending: boolean) => void
  items: SortSelectItem[]
  /** Legacy `@change`. */
  onCommit?: (value: string) => void
  /** Legacy `class` at the call site; applied to the component's own root element. */
  className?: string
}

/** Stub of legacy `components/controls/SortSelect.vue`; Task 4 overwrites it and keeps these props. */
export function SortSelect(_props: SortSelectProps) {
  return null
}
