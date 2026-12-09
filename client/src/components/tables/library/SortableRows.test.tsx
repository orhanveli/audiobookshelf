import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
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
})
