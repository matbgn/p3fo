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
  // Reserve a fixed right gutter for the score (widest case "100%") so a real
  // three-digit score never sits on top of the plotted line. The trend arrow
  // lives next to the label instead of the value, which keeps the gutter
  // narrow enough for the sparkline to stay legible at compact size.
  const lineEndX = chartRight - 54;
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
      <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
        {t('spotlight.consistency')}
        <span className={trendColor}>{trendArrow}</span>
      </span>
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
        <div className="pointer-events-none absolute inset-y-0 right-1 flex items-center">
          <span className="text-base font-bold tabular-nums">{data.currentScore}%</span>
        </div>
      </div>
    </div>
  );
};