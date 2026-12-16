import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRef, useState } from 'react'
import { describe, expect, it } from 'vitest'
import { VolumeControl, type VolumeControlHandle } from './VolumeControl'

function Harness({ initial = 1, handle }: { initial?: number; handle?: React.Ref<VolumeControlHandle> }) {
  const [volume, setVolume] = useState(initial)
  return (
    <div>
      <VolumeControl ref={handle} value={volume} onChange={setVolume} />
      <p data-testid="volume">{volume}</p>
    </div>
  )
}

/** jsdom ignores `offsetY` in the event init. */
function clickAt(el: HTMLElement, offsetY: number) {
  const event = new MouseEvent('click', { bubbles: true })
  Object.defineProperty(event, 'offsetY', { value: offsetY })
  act(() => void el.dispatchEvent(event))
}

const volume = () => Number(screen.getByTestId('volume').textContent)

describe('VolumeControl', () => {
  it('restores the localStorage volume on mount', () => {
    localStorage.setItem('volume', '0.4')
    render(<Harness />)
    expect(volume()).toBe(0.4)
    expect(screen.getByRole('button', { name: 'Volume' })).toHaveTextContent('volume_down')
  })

  it('ignores a non-numeric stored volume', () => {
    localStorage.setItem('volume', 'loud')
    render(<Harness />)
    expect(volume()).toBe(1)
  })

  it('mutes and unmutes with the icon, storing each value', async () => {
    const user = userEvent.setup()
    render(<Harness initial={0.8} />)
    await user.click(screen.getByRole('button', { name: 'Volume' }))
    expect(volume()).toBe(0)
    expect(localStorage.getItem('volume')).toBe('0')
    expect(screen.getByRole('button', { name: 'Volume' })).toHaveTextContent('volume_mute')
    await user.click(screen.getByRole('button', { name: 'Volume' }))
    expect(volume()).toBe(0.8)
    expect(localStorage.getItem('volume')).toBe('0.8')
  })

  it('unmutes to 0.5 when it started muted', async () => {
    const user = userEvent.setup()
    render(<Harness initial={0} />)
    await user.click(screen.getByRole('button', { name: 'Volume' }))
    expect(volume()).toBe(0.5)
  })

  it('toggleMute through the handle (M hotkey)', () => {
    const handle = createRef<VolumeControlHandle>()
    render(<Harness initial={0.6} handle={handle} />)
    act(() => handle.current!.toggleMute())
    expect(volume()).toBe(0)
    act(() => handle.current!.toggleMute())
    expect(volume()).toBe(0.6)
  })

  it('steps by 0.1 on the wheel while hovered, clamped to 0–1', () => {
    render(<Harness initial={0.95} />)
    const wrapper = screen.getByRole('button', { name: 'Volume' }).parentElement!
    fireEvent.wheel(window, { deltaY: -100 })
    expect(volume()).toBe(0.95)
    fireEvent.mouseOver(wrapper)
    fireEvent.wheel(window, { deltaY: -100 })
    expect(volume()).toBe(1)
    fireEvent.wheel(window, { deltaY: 100 })
    expect(volume()).toBeCloseTo(0.9)
    fireEvent.mouseLeave(wrapper)
    fireEvent.wheel(window, { deltaY: 100 })
    expect(volume()).toBeCloseTo(0.9)
  })

  it('sets the volume from a click on the track (92 px high), clamped', () => {
    render(<Harness initial={1} />)
    const track = screen.getByTestId('volume-track')
    clickAt(track, 46)
    expect(volume()).toBe(0.5)
    clickAt(track, 200)
    expect(volume()).toBe(0)
    expect(localStorage.getItem('volume')).toBe('0')
  })
})
