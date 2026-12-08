import { fireEvent, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { useClickOutside } from './use-click-outside'

function Box({ handler, event }: { handler: (e: MouseEvent) => void; event?: 'mousedown' | 'click' }) {
  const ref = useRef<HTMLDivElement>(null)
  useClickOutside(ref, handler, event)
  return (
    <div>
      <div ref={ref}>
        inside <span>child</span>
      </div>
      <p>outside</p>
    </div>
  )
}

describe('useClickOutside', () => {
  it('calls the handler for a mousedown outside only', () => {
    const handler = vi.fn()
    render(<Box handler={handler} />)
    fireEvent.mouseDown(screen.getByText('child'))
    expect(handler).not.toHaveBeenCalled()
    fireEvent.mouseDown(screen.getByText('outside'))
    expect(handler).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByText('outside'))
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('listens to click when asked, with the latest handler, and stops on unmount', () => {
    const first = vi.fn()
    const second = vi.fn()
    const { rerender, unmount } = render(<Box handler={first} event="click" />)
    rerender(<Box handler={second} event="click" />)
    fireEvent.click(screen.getByText('outside'))
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledTimes(1)
    unmount()
    fireEvent.click(document.body)
    expect(second).toHaveBeenCalledTimes(1)
  })
})
