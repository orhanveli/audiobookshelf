import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { PlaybackSpeedControl } from './PlaybackSpeedControl'

function Harness({ initial = 1, step, onCommit }: { initial?: number; step?: number; onCommit?: (v: number) => void }) {
  const [rate, setRate] = useState(initial)
  return (
    <div>
      <PlaybackSpeedControl value={rate} onChange={setRate} onCommit={onCommit} playbackRateIncrementDecrement={step} />
      <p data-testid="rate">{rate}</p>
      <button>outside</button>
      <button onClick={() => setRate(1.3)}>hotkey</button>
    </div>
  )
}

const openMenu = async (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByTestId('playback-speed-toggle'))

describe('PlaybackSpeedControl', () => {
  it('shows the rate with one decimal and opens the preset menu', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    expect(screen.getByTestId('playback-speed-toggle')).toHaveTextContent('1.0x')
    expect(screen.getByTestId('playback-speed-menu')).not.toBeVisible()
    await openMenu(user)
    expect(screen.getByTestId('playback-speed-menu')).toBeVisible()
    expect(screen.getAllByTestId('playback-speed-preset').map((p) => p.textContent)).toEqual(['0.5x', '1x', '1.2x', '1.5x', '2x'])
  })

  it('a preset sets the rate, closes the menu and commits it', async () => {
    const user = userEvent.setup()
    const onCommit = vi.fn()
    render(<Harness onCommit={onCommit} />)
    await openMenu(user)
    await user.click(screen.getByText('1.5', { selector: 'p', exact: false }))
    expect(screen.getByTestId('rate')).toHaveTextContent('1.5')
    expect(screen.getByTestId('playback-speed-menu')).not.toBeVisible()
    expect(onCommit).toHaveBeenCalledWith(1.5)
  })

  it('steps by the increment, rounded to 2 decimals, and commits on close outside', async () => {
    const user = userEvent.setup()
    const onCommit = vi.fn()
    render(<Harness onCommit={onCommit} />)
    await openMenu(user)
    await user.click(screen.getByRole('button', { name: 'add' }))
    await user.click(screen.getByRole('button', { name: 'add' }))
    expect(screen.getByTestId('rate')).toHaveTextContent('1.2')
    await user.click(screen.getByRole('button', { name: 'remove' }))
    expect(screen.getByTestId('rate')).toHaveTextContent('1.1')
    expect(onCommit).not.toHaveBeenCalled()
    await user.click(screen.getByText('outside'))
    expect(onCommit).toHaveBeenCalledWith(1.1)
  })

  it('does not commit when the rate is unchanged on close', async () => {
    const user = userEvent.setup()
    const onCommit = vi.fn()
    render(<Harness onCommit={onCommit} />)
    await openMenu(user)
    await user.click(screen.getByText('outside'))
    expect(onCommit).not.toHaveBeenCalled()
  })

  it('commits a rate changed elsewhere on any outside click, again on every click (legacy)', async () => {
    const user = userEvent.setup()
    const onCommit = vi.fn()
    render(<Harness onCommit={onCommit} />)
    await user.click(screen.getByText('hotkey'))
    expect(onCommit).not.toHaveBeenCalled()
    await user.click(screen.getByText('outside'))
    expect(onCommit).toHaveBeenCalledWith(1.3)
    await user.click(screen.getByText('outside'))
    expect(onCommit).toHaveBeenCalledTimes(2)
    await openMenu(user)
    await user.click(screen.getByText('outside'))
    expect(onCommit).toHaveBeenCalledTimes(2)
  })

  it('clamps to the 0.5–10 range', async () => {
    const user = userEvent.setup()
    const { unmount } = render(<Harness initial={10} />)
    await openMenu(user)
    expect(screen.getByRole('button', { name: 'add' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'remove' })).toBeEnabled()
    unmount()
    render(<Harness initial={0.5} />)
    await openMenu(user)
    expect(screen.getByRole('button', { name: 'remove' })).toBeDisabled()
  })

  it('shows two decimals for a 0.05 increment', async () => {
    const user = userEvent.setup()
    render(<Harness step={0.05} />)
    expect(screen.getByTestId('playback-speed-toggle')).toHaveTextContent('1.00x')
    await openMenu(user)
    await user.click(screen.getByRole('button', { name: 'add' }))
    expect(screen.getByTestId('rate')).toHaveTextContent('1.05')
    expect(screen.getByTestId('playback-speed-toggle')).toHaveTextContent('1.05x')
  })
})
