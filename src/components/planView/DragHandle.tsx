import React from 'react';
import { GripVertical } from 'lucide-react';

interface DragHandleProps {
  title: string;
  ariaLabel?: string;
  onArm: () => void;
}

export const DragHandle: React.FC<DragHandleProps> = ({ title, ariaLabel, onArm }) => (
  <div
    className="absolute -top-2.5 left-1/2 z-20 flex h-5 w-8 -translate-x-1/2 cursor-grab items-center justify-center rounded-full border bg-background text-muted-foreground shadow-sm hover:text-foreground active:cursor-grabbing"
    title={title}
    aria-label={ariaLabel ?? title}
    onMouseDown={(e) => {
      e.stopPropagation();
      onArm();
    }}
    onClick={(e) => e.stopPropagation()}
  >
    <GripVertical className="h-3.5 w-3.5" />
  </div>
);
