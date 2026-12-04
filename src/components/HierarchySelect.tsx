import React from 'react';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';

export interface HierarchySelectOption {
  id: string;
  name?: string | null;
  path?: string | null;
  depth: number;
  color?: string | null;
}

interface HierarchySelectProps {
  options: readonly HierarchySelectOption[];
  value: string;
  onValueChange: (value: string) => void;
  /** Value used when nothing is selected; also excluded from the fallback. */
  sentinelValue: string;
  sentinelLabel: string;
  placeholder: string;
  /** Label shown for a selected id that no longer exists in the hierarchy. */
  unknownLabel: string;
  icon: React.ReactNode;
  ariaLabel?: string;
  showColor?: boolean;
  className?: string;
  depthStep?: number;
}

const HierarchySelectInner: React.FC<HierarchySelectProps> = ({
  options,
  value,
  onValueChange,
  sentinelValue,
  sentinelLabel,
  placeholder,
  unknownLabel,
  icon,
  ariaLabel,
  showColor = false,
  className,
  depthStep = 10,
}) => {
  const resolvedOptions = React.useMemo(() => {
    if (!value || value === sentinelValue || options.some((option) => option.id === value)) {
      return options;
    }
    return [...options, { id: value, name: unknownLabel, path: '', depth: 0 }];
  }, [options, sentinelValue, unknownLabel, value]);

  return (
    <Select value={value || sentinelValue} onValueChange={onValueChange}>
      <SelectTrigger className={cn('h-8', className)} aria-label={ariaLabel}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={sentinelValue}>{sentinelLabel}</SelectItem>
        {resolvedOptions.map((option) => (
          <SelectItem key={option.id} value={option.id}>
            <span
              className="flex min-w-0 items-center gap-1.5"
              style={{ paddingLeft: option.depth * depthStep }}
            >
              {icon}
              {showColor && option.color && (
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: option.color }}
                  aria-hidden
                />
              )}
              <span className="truncate">
                {option.path || option.name || unknownLabel}
              </span>
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
};

export const HierarchySelect = React.memo(HierarchySelectInner);
