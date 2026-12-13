import React, { useCallback } from 'react';
import { Button } from '@/components/ui/button';
import { Maximize2, Minimize2 } from 'lucide-react';
import { useFocusMode } from '@/hooks/useFocusMode';
import { cn } from '@/lib/utils';

interface GlobalFocusModeToggleProps {
  activeViewId: string;
  /** Render a full-width, labelled button (used inside the mobile header menu). */
  showLabel?: boolean;
  /** Icon-only square button (used in the header utility row on narrow screens). */
  compact?: boolean;
}

export const GlobalFocusModeToggle: React.FC<GlobalFocusModeToggleProps> = ({ activeViewId, showLabel = false, compact = false }) => {
  const { isFocusMode } = useFocusMode();

  const handleToggle = useCallback(() => {
    window.dispatchEvent(new CustomEvent('togglefocusmode', { detail: { viewId: activeViewId } }));
  }, [activeViewId]);

  const handleExit = useCallback(() => {
    window.dispatchEvent(new CustomEvent('exitfocusmode', { detail: { viewId: activeViewId } }));
  }, [activeViewId]);

  return (
    <Button
      variant={isFocusMode ? "secondary" : "outline"}
      size="sm"
      onClick={isFocusMode ? handleExit : handleToggle}
      title={isFocusMode ? 'Exit Focus Mode (F11 or Esc)' : 'Enter Focus Mode (F11)'}
      aria-label={isFocusMode ? 'Exit focus mode' : 'Enter focus mode'}
      className={cn(
        showLabel
          ? 'h-10 w-full justify-start gap-2 px-3'
          : compact
            ? 'h-8 w-8 p-0'
            : 'h-7 w-7 sm:h-8 sm:w-8 sm:px-2 sm:w-auto p-0'
      )}
    >
      {isFocusMode ? (
        <Minimize2 className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
      ) : (
        <Maximize2 className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
      )}
      <span className={showLabel ? 'text-sm' : compact ? 'hidden' : 'hidden sm:inline sm:ml-1.5 text-xs'}>Focus</span>
    </Button>
  );
};
