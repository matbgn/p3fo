import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useSprints, toSprintTask } from '@/hooks/useSprints';
import { useAllTasks } from '@/hooks/useAllTasks';
import { useSettingsContext } from '@/context/SettingsContext';
import { buildBurndown } from '@/lib/sprint-types';
import { isScopeInActiveScope } from '@/lib/scope-state';
import { computeBurndownProjection } from '@/utils/burndownProjection';

interface SprintBurndownSparklineProps {
  width?: number;
  height?: number;
}

/** How many trailing burndown days the preview zooms into. */
const ZOOM_WINDOW = 10;

/**
 * Compact burndown preview for the spotlight, matching the full chart's
 * look: the projected burn is the amber dashed line on top, the ideal burn is
 * the grey dashed line below it, and the actual remaining is the pale flat
 * line near the bottom. Each series is mapped into its own band so the three
 * read clearly at this size; the projected landing and remaining count sit to
 * the right like the reference card.
 */
export const SprintBurndownSparkline: React.FC<SprintBurndownSparklineProps> = ({
  width = 132,
  height = 64,
}) => {
  const { t } = useTranslation();
  const { activeSprint, loading } = useSprints();
  const { tasks } = useAllTasks();
  const { settings } = useSettingsContext();
  const timeZone = settings.timezone ?? 'Europe/Zurich';

  const points = useMemo(() => {
    if (!activeSprint) return [];
    // Match the ceremony overlay's task set exactly. Reading every task here
    // made the sparkline disagree with the full burndown whenever rows lived in
    // another scope or under the legacy 'root' sentinel before migration.
    const scopedTasks = tasks
      .filter((task) => isScopeInActiveScope(task.scopeCircleId))
      .map(toSprintTask);
    return buildBurndown(activeSprint, scopedTasks, timeZone);
  }, [activeSprint, tasks, timeZone]);

  if (loading || !activeSprint || points.length < 2) return null;

  const max = Math.max(activeSprint.capacity.targetPoints, 1);
  const projectionData = computeBurndownProjection(points, activeSprint, max);
  const remaining = points[points.length - 1].remaining;

  const chartLeft = 3;
  const chartRight = width - 3;
  // Compact cards (lg–xl) give the projected-points pill a wider right gutter
  // so it never crowds the projected line; full-size cards keep the split.
  const lineEndX = chartLeft + (chartRight - chartLeft) * (width >= 132 ? 0.6 : 0.55);

  const zoomStart = Math.max(0, points.length - ZOOM_WINDOW);
  const windowPoints = points.slice(zoomStart);
  const count = windowPoints.length;
  const xFor = (index: number) =>
    chartLeft + ((index - zoomStart) / Math.max(1, count - 1)) * (lineEndX - chartLeft);

  // Shared value scale anchored at the bottom line (0 → bottom) so the
  // projection and ideal both touch the bottom bar at zero and otherwise sit a
  // distance proportional to their value, matching the real burndown geometry.
  const baselineY = height * 0.82;
  const topY = height * 0.1;

  const projectionFrom = projectionData ? Math.max(projectionData.startIndex, zoomStart) : 0;
  const projectionIndices = projectionData
    ? points.slice(projectionFrom).map((_, offset) => projectionFrom + offset)
    : [];
  const projectionValues = projectionData
    ? projectionIndices.map((index) => projectionData.values[index - projectionData.startIndex])
    : [];

  const scaleMax = Math.max(
    1,
    ...windowPoints.map((point) => point.remaining),
    ...windowPoints.map((point) => point.ideal),
    ...projectionValues,
  );
  const valueY = (value: number) => baselineY - (value / scaleMax) * (baselineY - topY);

  const windowIndices = windowPoints.map((_, offset) => zoomStart + offset);
  // The live remaining is the flat pale reference line along the bottom.
  const actual = windowIndices.map((index) => `${xFor(index)},${baselineY}`).join(' ');
  const ideal = windowPoints
    .map((point, offset) => `${xFor(zoomStart + offset)},${valueY(point.ideal)}`)
    .join(' ');
  const projection = projectionData
    ? projectionIndices
        .map((index) => `${xFor(index)},${valueY(projectionData.values[index - projectionData.startIndex])}`)
        .join(' ')
    : null;

  const badgeLabel = projectionData
    ? t('spotlight.projectedPoints', '≈ {{points}} pts', { points: Math.round(projectionData.endValue) })
    : '';

  return (
    <div className="flex flex-col items-start gap-0.5">
      <span className="text-[10px] text-muted-foreground">{t('spotlight.burndown', 'Burndown')}</span>
      <div className="relative">
        <svg
          width={width}
          height={height}
          className="block shrink-0"
          role="img"
          aria-label={t('spotlight.burndown', 'Burndown')}
        >
          <polyline
            points={ideal}
            fill="none"
            stroke="hsl(var(--muted-foreground))"
            strokeOpacity={0.5}
            strokeDasharray="5 5"
            strokeWidth={1.4}
          />
          <polyline
            points={actual}
            fill="none"
            stroke="hsl(var(--muted-foreground))"
            strokeOpacity={0.35}
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {projection && (
            <polyline
              points={projection}
              fill="none"
              stroke="#f59e0b"
              strokeWidth={2}
              strokeDasharray="5 4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}
          <text x={chartRight} y={height - 4} textAnchor="end">
            <tspan
              fontSize={16}
              fontWeight={700}
              fill="hsl(var(--foreground))"
              style={{ fontVariantNumeric: 'tabular-nums' }}
            >
              {remaining}
            </tspan>
            <tspan fontSize={10} fontWeight={400} fill="hsl(var(--muted-foreground))" dx={2}>
              {t('spotlight.pointsLeftSuffix', 'left')}
            </tspan>
          </text>
        </svg>
        {projectionData && (
          <span className="absolute right-0 top-1.5 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold tabular-nums text-amber-700">
            {badgeLabel}
          </span>
        )}
      </div>
    </div>
  );
};
