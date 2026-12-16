import { screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test/render'
import { TimePicker } from './TimePicker'

function Harness({ initial, onChange, showThreeDigitHour }: { initial: number; onChange: (v: number) => void; showThreeDigitHour?: boolean }) {
  const [value, setValue] = useState(initial)
  return (
    <div>
      <p>outside</p>
      <TimePicker
        value={value}
        showThreeDigitHour={showThreeDigitHour}
        onChange={(v) => {
          onChange(v)
          setValue(v)
        }}
      />
    </div>
  )
}

const display = () => document.querySelector('[data-testid="time-picker"] .flex')!.textContent
const digits = () => Array.from(document.querySelectorAll<HTMLElement>('[data-testid="time-picker"] [data-digit]'))

describe('TimePicker', () => {
  it('shows 3661 as 01:01:01', async () => {
    renderWithProviders(<Harness initial={3661} onChange={() => {}} />)
    await screen.findByText('outside')
    expect(display()).toBe('01:01:01')
  })

  it('typing 000200 from the first digit ends at onChange(120)', async () => {
    const onChange = vi.fn()
    const { user } = renderWithProviders(<Harness initial={3661} onChange={onChange} />)
    await screen.findByText('outside')
    await user.click(digits()[0])
    await user.keyboard('000200')
    expect(display()).toBe('00:02:00')
    expect(onChange).toHaveBeenLastCalledWith(120)
  })

  it('a click focuses the last digit; arrows change and move; tens of minutes wrap at 6', async () => {
    const onChange = vi.fn()
    const { user } = renderWithProviders(<Harness initial={0} onChange={onChange} />)
    await screen.findByText('outside')
    await user.click(document.querySelector<HTMLElement>('[data-testid="time-picker"] > div')!)
    expect(digits()[5]).toHaveClass('digit-focused')
    await user.keyboard('{ArrowUp}')
    expect(onChange).toHaveBeenLastCalledWith(1)
    await user.keyboard('{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowDown}')
    expect(display()).toBe('00:50:01')
    expect(onChange).toHaveBeenLastCalledWith(3001)
    await user.keyboard('7')
    expect(display()).toBe('00:50:01')
    expect(digits()[3]).toHaveClass('digit-focused')
  })

  it('Escape and an outside click remove the focus', async () => {
    const { user } = renderWithProviders(<Harness initial={0} onChange={() => {}} />)
    await screen.findByText('outside')
    await user.click(digits()[2])
    expect(digits()[2]).toHaveClass('digit-focused')
    await user.keyboard('{Escape}')
    expect(document.querySelector('.digit-focused')).toBeNull()
    await user.click(digits()[2])
    await user.click(screen.getByText('outside'))
    expect(document.querySelector('.digit-focused')).toBeNull()
  })

  it('shows three hour digits over 99 hours or when asked', async () => {
    renderWithProviders(<Harness initial={360000} onChange={() => {}} />)
    await screen.findByText('outside')
    expect(display()).toBe('100:00:00')
  })

  it('showThreeDigitHour pads the hours', async () => {
    renderWithProviders(<Harness initial={60} onChange={() => {}} showThreeDigitHour />)
    await screen.findByText('outside')
    expect(display()).toBe('000:01:00')
  })
})
