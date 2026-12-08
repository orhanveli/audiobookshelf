import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { Checkbox } from './Checkbox'

function Harness({ initial = false, partial, onChange }: { initial?: boolean; partial?: boolean; onChange?: (v: boolean) => void }) {
  const [value, setValue] = useState(initial)
  return (
    <Checkbox
      label="Agree"
      ariaLabel="Agree"
      value={value}
      partial={partial}
      onChange={(v) => {
        onChange?.(v)
        setValue(v)
      }}
    />
  )
}

describe('Checkbox', () => {
  it('toggles on click, Space and Enter (legacy enterKeydown)', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const box = screen.getByRole('checkbox', { name: 'Agree' })
    await user.click(box)
    expect(box).toHaveAttribute('aria-checked', 'true')
    await user.keyboard(' ')
    expect(box).toHaveAttribute('aria-checked', 'false')
    await user.keyboard('{Enter}')
    expect(box).toHaveAttribute('aria-checked', 'true')
  })

  it('partial is announced as mixed and a click checks it', async () => {
    const onChange = vi.fn()
    const user = userEvent.setup()
    render(<Harness partial onChange={onChange} />)
    const box = screen.getByRole('checkbox', { name: 'Agree' })
    expect(box).toHaveAttribute('aria-checked', 'mixed')
    await user.click(box)
    expect(onChange).toHaveBeenCalledWith(true)
  })

  it('disabled ignores Enter', async () => {
    const onChange = vi.fn()
    const user = userEvent.setup()
    render(<Checkbox ariaLabel="Agree" value={false} disabled onChange={onChange} />)
    screen.getByRole('checkbox', { name: 'Agree' }).focus()
    await user.keyboard('{Enter}')
    expect(onChange).not.toHaveBeenCalled()
  })
})
