import { act, render, screen } from '@testing-library/react'
import { StrictMode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { bus } from '@/lib/bus'
import { PlayerUi } from './PlayerUi'

const noop = vi.fn()
const callbacks = { onPlayPause: noop, onJumpForward: noop, onJumpBackward: noop, onSetVolume: noop, onSetPlaybackRate: noop, onSeek: noop }

describe('PlayerUi', () => {
  it('keeps the legacy 00:00:00 timestamp on mount under StrictMode', () => {
    render(
      <StrictMode>
        <PlayerUi {...callbacks} />
      </StrictMode>
    )
    expect(screen.getByTestId('player-current-time')).toHaveTextContent('00:00:00')
    // The rate watcher still runs on a change.
    act(() => bus.emit('player-hotkey', 'Shift-ArrowUp'))
    expect(screen.getByTestId('player-current-time')).toHaveTextContent(/^0:00$/)
  })
})
