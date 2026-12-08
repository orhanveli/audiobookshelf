import { screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test/render'
import { ToggleSwitch } from './ToggleSwitch'

function Harness({ onChange, disabled, size }: { onChange: (v: boolean) => void; disabled?: boolean; size?: 'sm' | 'md' }) {
  const [value, setValue] = useState(false)
  return (
    <ToggleSwitch
      label="Enable"
      value={value}
      disabled={disabled}
      size={size}
      onChange={(v) => {
        onChange(v)
        setValue(v)
      }}
    />
  )
}

describe('ToggleSwitch', () => {
  it('toggles on click with the legacy on/off colours and sizes', async () => {
    const onChange = vi.fn()
    const { user } = renderWithProviders(<Harness onChange={onChange} />)
    const sw = await screen.findByRole('switch', { name: 'Enable' })
    expect(sw).toHaveClass('bg-primary')
    expect(sw.style.width).toBe('40px')
    await user.click(sw)
    expect(onChange).toHaveBeenCalledWith(true)
    expect(sw).toHaveAttribute('aria-checked', 'true')
    expect(sw).toHaveClass('bg-success')
    expect(sw.firstElementChild).toHaveClass('translate-x-5', 'bg-white')
  })

  it('small size is 32px wide with a 16px thumb', async () => {
    renderWithProviders(<Harness onChange={() => {}} size="sm" />)
    const sw = await screen.findByRole('switch', { name: 'Enable' })
    expect(sw.style.width).toBe('32px')
    expect((sw.firstElementChild as HTMLElement).style.width).toBe('16px')
  })

  it('disabled does not toggle', async () => {
    const onChange = vi.fn()
    const { user } = renderWithProviders(<Harness onChange={onChange} disabled />)
    const sw = await screen.findByRole('switch', { name: 'Enable' })
    expect(sw).toHaveClass('cursor-not-allowed')
    expect(sw.firstElementChild).toHaveClass('bg-gray-300')
    await user.click(sw)
    expect(onChange).not.toHaveBeenCalled()
  })
})
