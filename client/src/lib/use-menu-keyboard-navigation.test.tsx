import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useMenuKeyboardNavigation } from './use-menu-keyboard-navigation'

function Menu({ items, onSelect, onSubmit }: { items: string[]; onSelect: (item: string) => void; onSubmit?: () => void }) {
  const nav = useMenuKeyboardNavigation({ items, onSelect: (_e, item) => onSelect(item), onSubmit })
  return (
    <div>
      <input aria-label="Search" onKeyDown={nav.handleKeyDown} />
      <ul>
        {items.map((item) => (
          <li key={item} data-selected={nav.isItemSelected(item)}>
            {item}
          </li>
        ))}
      </ul>
    </div>
  )
}

const selected = () => document.querySelector('[data-selected="true"]')?.textContent ?? null

describe('useMenuKeyboardNavigation (legacy menuKeyboardNavigation mixin)', () => {
  it('ArrowDown starts at the first item and stops at the last; ArrowUp starts at the last and stops at the first', () => {
    render(<Menu items={['a', 'b', 'c']} onSelect={() => {}} />)
    const input = screen.getByLabelText('Search')
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(selected()).toBe('a')
    for (let i = 0; i < 5; i++) fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(selected()).toBe('c')
    fireEvent.keyDown(input, { key: 'x' })
    expect(selected()).toBeNull()
    fireEvent.keyDown(input, { key: 'ArrowUp' })
    expect(selected()).toBe('c')
    for (let i = 0; i < 5; i++) fireEvent.keyDown(input, { key: 'ArrowUp' })
    expect(selected()).toBe('a')
  })

  it('Enter selects the highlighted item, or submits with none', () => {
    const onSelect = vi.fn()
    const onSubmit = vi.fn()
    render(<Menu items={['a', 'b']} onSelect={onSelect} onSubmit={onSubmit} />)
    const input = screen.getByLabelText('Search')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSubmit).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSelect).toHaveBeenCalledWith('b')
    expect(onSubmit).toHaveBeenCalledTimes(1)
  })
})
