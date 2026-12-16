import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { SortableRows } from './SortableRows'

const items = [
  { id: 'a', include: true },
  { id: 'b', include: false }
]

describe('SortableRows', () => {
  it('isDraggable false disables the handle (legacy draggable=".item")', () => {
    render(
      <SortableRows
        items={items}
        onReorder={() => {}}
        isDraggable={(i) => i.include}
        renderItem={(item, { handle }) => (
          <span data-testid={item.id} {...handle}>
            {item.id}
          </span>
        )}
      />
    )
    expect(screen.getByTestId('a')).toHaveAttribute('aria-disabled', 'false')
    expect(screen.getByTestId('b')).toHaveAttribute('aria-disabled', 'true')
  })

  it('a cancelled drag calls onDragEnd (vuedraggable fires @end on cancel)', async () => {
    const onDragStart = vi.fn()
    const onDragEnd = vi.fn()
    const onReorder = vi.fn()
    render(
      <SortableRows
        items={items}
        onReorder={onReorder}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        renderItem={(item, { handle }) => (
          <span data-testid={item.id} {...handle}>
            {item.id}
          </span>
        )}
      />
    )
    const handle = screen.getByTestId('a')
    handle.focus()
    await act(async () => {
      fireEvent.keyDown(handle, { code: 'Space' })
    })
    expect(onDragStart).toHaveBeenCalledTimes(1)
    // dnd-kit's KeyboardSensor attaches its keydown listener in a setTimeout after activation: flush that one task.
    await act(() => new Promise((r) => setTimeout(r)))
    await act(async () => {
      fireEvent.keyDown(handle, { code: 'Escape' })
    })
    expect(onDragEnd).toHaveBeenCalledTimes(1)
    expect(onReorder).not.toHaveBeenCalled()
  })
})
