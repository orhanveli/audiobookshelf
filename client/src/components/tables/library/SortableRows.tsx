import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent, type DragStartEvent } from '@dnd-kit/core'
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import type { CSSProperties, ReactNode } from 'react'
import './draggable.css'

export interface SortableRowsProps<T extends { id: string }> {
  items: T[]
  /** Called with the reordered list once a drag ends on a different row. */
  onReorder: (items: T[]) => void
  onDragStart?: () => void
  onDragEnd?: () => void
  /** Legacy `draggable=".item"`: rows for which this is false can be neither dragged nor dropped on. */
  isDraggable?: (item: T) => boolean
  className?: string
  /** Renders one row; `handle` is the props for the drag handle element. */
  renderItem: (item: T, state: { handle: HandleProps; dragging: boolean }) => ReactNode
}

export type HandleProps = Record<string, unknown> & { ref: (el: HTMLElement | null) => void }

function Row<T extends { id: string }>({ item, renderItem, draggable }: { item: T; renderItem: SortableRowsProps<T>['renderItem']; draggable: boolean }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: item.id, disabled: { draggable: !draggable, droppable: !draggable } })
  const style: CSSProperties = { transform: transform ? `translate3d(${Math.round(transform.x)}px, ${Math.round(transform.y)}px, 0)` : undefined, transition }
  return (
    <div ref={setNodeRef} style={style} className={isDragging ? 'item sortable-ghost' : 'item'}>
      {renderItem(item, { handle: { ...attributes, ...listeners, ref: setActivatorNodeRef }, dragging: isDragging })}
    </div>
  )
}

/** The dnd-kit replacement for legacy `vuedraggable` lists (handle `.drag-handle`, vertical). */
export function SortableRows<T extends { id: string }>({ items, onReorder, onDragStart, onDragEnd, isDraggable, className = 'list-group', renderItem }: SortableRowsProps<T>) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }))
  const start = (_e: DragStartEvent) => onDragStart?.()
  const end = ({ active, over }: DragEndEvent) => {
    onDragEnd?.()
    if (!over || active.id === over.id) return
    const from = items.findIndex((i) => i.id === active.id)
    const to = items.findIndex((i) => i.id === over.id)
    if (from < 0 || to < 0) return
    onReorder(arrayMove(items, from, to))
  }
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={start} onDragEnd={end} onDragCancel={() => onDragEnd?.()}>
      <SortableContext items={items.map((i) => i.id)} strategy={verticalListSortingStrategy}>
        <div className={className}>
          {items.map((item) => (
            <Row key={item.id} item={item} renderItem={renderItem} draggable={isDraggable ? isDraggable(item) : true} />
          ))}
        </div>
      </SortableContext>
    </DndContext>
  )
}
