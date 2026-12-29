import React, { useRef, useState } from 'react';
import { isColumnDrag, readColumnDragId } from '@/lib/column-order';

interface NestedDragDepthOptions {
  onFirstEnter?: () => void;
  onLeaveAll?: () => void;
}

/**
 * Track dragenter/dragleave nesting depth so leaving a child element does not
 * cancel a drop target owned by an ancestor. Shared by cards, groups, and
 * columns.
 */
export function useNestedDragDepth({
  onFirstEnter,
  onLeaveAll,
}: NestedDragDepthOptions = {}) {
  const depthRef = useRef(0);
  const enter = () => {
    depthRef.current += 1;
    if (depthRef.current === 1) onFirstEnter?.();
  };
  const leave = () => {
    depthRef.current = Math.max(0, depthRef.current - 1);
    if (depthRef.current === 0) onLeaveAll?.();
  };
  const reset = () => {
    depthRef.current = 0;
  };
  return { enter, leave, reset };
}

/**
 * Nested drag-depth and drop-target state machine shared by CardView and
 * CardGroupView so both drop targets accept, highlight, and reject column drags
 * the same way.
 */
export function useNestedDropTarget(onDrop?: (e: React.DragEvent) => void) {
  const [isDropTarget, setIsDropTarget] = useState(false);
  const { enter, leave, reset } = useNestedDragDepth({
    onFirstEnter: () => setIsDropTarget(true),
    onLeaveAll: () => setIsDropTarget(false),
  });
  const clear = () => {
    reset();
    setIsDropTarget(false);
  };
  return {
    isDropTarget,
    reset: clear,
    onDragEnter: () => {
      if (!onDrop) return;
      enter();
    },
    onDragOver: (e: React.DragEvent) => {
      if (!onDrop || isColumnDrag(e.dataTransfer)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
    },
    onDragLeave: () => {
      if (!onDrop) return;
      leave();
    },
    onDrop: (e: React.DragEvent) => {
      clear();
      if (!onDrop || isColumnDrag(e.dataTransfer) || readColumnDragId(e.dataTransfer)) return;
      e.preventDefault();
      e.stopPropagation();
      onDrop(e);
    },
  };
}
