import { screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test/render'
import { Dropdown, dropdownButtonClass, type DropdownItem } from './Dropdown'

const items: DropdownItem[] = [
  { text: 'One', value: 'one' },
  { text: 'Two', value: 'two', subtext: 'second' },
  { text: 'Three', value: 'three' }
]

function Harness({ onChange, disabled }: { onChange: (v: string | number) => void; disabled?: boolean }) {
  const [value, setValue] = useState<string | number>('one')
  return (
    <div>
      <p>outside</p>
      <Dropdown
        label="Pick"
        value={value}
        items={items}
        disabled={disabled}
        onChange={(v) => {
          onChange(v)
          setValue(v)
        }}
      />
    </div>
  )
}

describe('Dropdown', () => {
  it('a disabled button keeps its gray-600 border, like legacy', () => {
    expect(dropdownButtonClass(false, true).split(' ')).toContain('border-gray-600')
  })

  it('shows the selected text and an aria label with the label', async () => {
    renderWithProviders(<Harness onChange={() => {}} />)
    const button = await screen.findByRole('button', { name: 'Pick: One' })
    expect(button).toHaveTextContent('One')
    expect(screen.getByText('Pick')).toBeInTheDocument()
  })

  it('ArrowDown, ArrowDown, Enter selects the second item', async () => {
    const onChange = vi.fn()
    const { user } = renderWithProviders(<Harness onChange={onChange} />)
    await user.click(await screen.findByRole('button', { name: 'Pick: One' }))
    expect(screen.getAllByRole('menuitem')).toHaveLength(3)
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}')
    expect(onChange).toHaveBeenCalledWith('two')
    expect(screen.queryByRole('menuitem')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Pick: Two second' })).toBeInTheDocument()
  })

  it('a click on an item selects it', async () => {
    const onChange = vi.fn()
    const { user } = renderWithProviders(<Harness onChange={onChange} />)
    await user.click(await screen.findByRole('button', { name: 'Pick: One' }))
    await user.click(screen.getByRole('menuitem', { name: 'Three' }))
    expect(onChange).toHaveBeenCalledWith('three')
  })

  it('an outside click closes the menu without selecting', async () => {
    const onChange = vi.fn()
    const { user } = renderWithProviders(<Harness onChange={onChange} />)
    await user.click(await screen.findByRole('button', { name: 'Pick: One' }))
    expect(screen.getAllByRole('menuitem')).toHaveLength(3)
    await user.click(screen.getByText('outside'))
    expect(screen.queryByRole('menuitem')).not.toBeInTheDocument()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('disabled does not open', async () => {
    const { user } = renderWithProviders(<Harness onChange={() => {}} disabled />)
    const button = await screen.findByRole('button', { name: 'Pick: One' })
    expect(button).toHaveClass('cursor-not-allowed')
    await user.click(button)
    expect(screen.queryByRole('menuitem')).not.toBeInTheDocument()
  })
})
