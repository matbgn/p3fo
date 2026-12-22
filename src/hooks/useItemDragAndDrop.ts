import { type DragEvent } from 'react';
import { useArmedDrag } from './useArmedDrag';
import { useNestedDropTarget } from './useNestedDropTarget';

interface ItemDragAndDropOptions {
  enabled: boolean;
  onDragStart: (e: DragEvent) => void;
  onDrop?: (e: DragEvent) => void;
}

/**
 * Combined drag-source and nested drop-target wiring for cards and groups.
 * Both item components spread the returned props so the armed-drag lifecycle
 * and drop-target handlers cannot drift between them.
 */
export function useItemDragAndDrop({
  enabled,
  onDragStart,
  onDrop,
}: ItemDragAndDropOptions) {
  const { dragArmed, armDrag, disarmDrag } = useArmedDrag();
  const dropTarget = useNestedDropTarget(onDrop);

  return {
    armDrag,
    isDropTarget: dropTarget.isDropTarget,
    dragProps: {
      draggable: enabled && dragArmed,
      onDragStart: (e: DragEvent) => {
        onDragStart(e);
        disarmDrag();
      },
      onDragEnd: () => {
        dropTarget.reset();
        disarmDrag();
      },
    },
    dropProps: {
      onDragEnter: dropTarget.onDragEnter,
      onDragOver: dropTarget.onDragOver,
      onDragLeave: dropTarget.onDragLeave,
      onDrop: dropTarget.onDrop,
    },
  };
}
