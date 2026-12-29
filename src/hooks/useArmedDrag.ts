import { useEffect, useState } from 'react';

/**
 * Arm a draggable item only while its grip is pressed, and disarm on mouseup
 * so cards/groups cannot be dragged by their body. Shared by CardView and
 * CardGroupView so the drag-handle lifecycle cannot drift between them.
 */
export function useArmedDrag() {
  const [dragArmed, setDragArmed] = useState(false);

  useEffect(() => {
    if (!dragArmed) return;
    const disarm = () => setDragArmed(false);
    window.addEventListener('mouseup', disarm);
    return () => window.removeEventListener('mouseup', disarm);
  }, [dragArmed]);

  return {
    dragArmed,
    armDrag: () => setDragArmed(true),
    disarmDrag: () => setDragArmed(false),
  };
}
