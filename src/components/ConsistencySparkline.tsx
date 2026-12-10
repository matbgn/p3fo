import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useConsistencyScore } from '@/hooks/useConsistencyScore';
import { useUserSettings } from '@/hooks/useUserSettings';
import { computeConsistencyTrend, getTrendDisplay } from '@/utils/consistencyTrend';

interface ConsistencySparklineProps {
  width?: number;
  height?: number;
}

export const ConsistencySparkline: React.FC<ConsistencySparklineProps> = ({ width = 132, height = 64 }) => {
  const { t } = useTranslation();
  const { userId } = useUserSettings();
  const { data, isLoading } = useConsistencyScore(userId);

  const sparklineData = useMemo(() => {
    if (!data) return [];
    return data.scoreHistory.slice(-14).map((e) => e.score);
  }, [data]);

  if (isLoading || !data || sparklineData.length < 2) return null;

  const trend = computeConsistencyTrend(data.scoreHistory);
  const { arrow: trendArrow, colorClass: trendColor } = getTrendDisplay(trend);

  const dataMin = Math.min(...sparklineData);
  const dataMax = Math.max(...sparklineData);
  const spread = dataMax - dataMin;
  const padding = spread === 0 ? 1 : spread * 0.30;
  const min = Math.max(0, dataMin - padding);
  const max = Math.min(100, dataMax + padding);
  const chartLeft = 3;
  const chartRight = width - 3;
  // Same plotting footprint as the burndown: the line uses the left ~60% and
  // the right side is reserved for the value, so both mini charts share one
  // x-scale instead of one being stretched across the full width.
  const lineEndX = chartLeft + (chartRight - chartLeft) * 0.6;
  const chartTop = 6;
  const chartBottom = height - 6;
  const points = sparklineData
    .map((score, i) => {
      const x = chartLeft + (i / (sparklineData.length - 1)) * (lineEndX - chartLeft);
      const y = chartBottom - ((score - min) / (max - min)) * (chartBottom - chartTop);
      return `${x},${y}`;
    })
    .join(' ');

  return (
    <div className="flex flex-col items-start gap-0.5">
      <span className="text-[10px] text-muted-foreground">{t('spotlight.consistency')}</span>
      <div className="relative">
        <svg width={width} height={height} className="block shrink-0">
          <polyline
            points={points}
            fill="none"
            stroke="hsl(var(--primary))"
            strokeWidth={2.4}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        <div className="pointer-events-none absolute inset-y-0 right-1 flex items-center gap-1">
          <span className="text-base font-bold tabular-nums">{data.currentScore}%</span>
          <span className={`text-xs ${trendColor}`}>{trendArrow}</span>
        </div>
      </div>
    </div>
  );
};