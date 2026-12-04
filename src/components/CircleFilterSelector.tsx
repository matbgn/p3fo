import React from 'react';
import { useTranslation } from 'react-i18next';
import { Circle } from 'lucide-react';
import { useCirclesSnapshot } from '@/hooks/useCircles';
import { listCircles } from '@/lib/role-path';
import { HierarchySelect } from '@/components/HierarchySelect';

interface CircleFilterSelectorProps {
  selectedCircleId?: string | null;
  onCircleChange: (circleId: string | null) => void;
}

const CircleFilterSelectorInner: React.FC<CircleFilterSelectorProps> = ({
  selectedCircleId,
  onCircleChange,
}) => {
  const { t } = useTranslation();
  const circles = useCirclesSnapshot();
  const circleOptions = React.useMemo(() => listCircles(circles), [circles]);

  return (
    <HierarchySelect
      options={circleOptions}
      value={selectedCircleId || 'all'}
      onValueChange={(value) => onCircleChange(value === 'all' ? null : value)}
      sentinelValue="all"
      sentinelLabel={t('filters.allCircles')}
      placeholder={t('filters.circlePlaceholder')}
      ariaLabel={t('filters.circle')}
      unknownLabel={t('task.unknownCircle')}
      icon={<Circle className="h-3 w-3 shrink-0 text-muted-foreground" />}
      className="w-40"
      depthStep={10}
    />
  );
};

export const CircleFilterSelector = React.memo(CircleFilterSelectorInner);
