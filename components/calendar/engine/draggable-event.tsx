import { motion } from 'motion/react';
import type React from 'react';
import type { ReactNode } from 'react';
import { useDragDrop } from '@/components/calendar/engine/dnd-context';
import type { IEvent } from '@/components/calendar/engine/interfaces';

interface DraggableEventProps {
  event: IEvent;
  children: ReactNode;
  className?: string;
}

export function DraggableEvent({ event, children, className }: DraggableEventProps) {
  const { startDrag, endDrag, isDragging, draggedEvent } = useDragDrop();

  // An event of a read-only calendar, or the copy of the last visit, which can be old.
  const movable = !event.readOnly;
  const isCurrentlyDragged = isDragging && draggedEvent?.id === event.id;

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    e.stopPropagation();
  };

  return (
    <motion.div
      className={`${className || ''} w-full ${isCurrentlyDragged ? 'opacity-50 cursor-grabbing' : movable ? 'cursor-grab' : 'cursor-pointer'}`}
      draggable={movable}
      onClick={(e: React.MouseEvent<HTMLDivElement>) => handleClick(e)}
      onDragStart={(e) => {
        if (!movable) return;
        (e as DragEvent).dataTransfer!.setData('text/plain', event.id.toString());
        startDrag(event);
      }}
      onDragEnd={() => {
        endDrag();
      }}
    >
      {children}
    </motion.div>
  );
}
